import React, { useCallback, useEffect, useRef, useState } from 'react';

interface StreamReceiverProps {
  deviceId: string;
  deviceName?: string;
  isVirtualCamActive?: boolean;
  isRecording?: boolean;
  muted?: boolean;
  enableSnapshots?: boolean;
  /** Keep the peer connection alive even when this component unmounts. */
  persistent?: boolean;
  onStatsUpdate?: (stats: StreamStats) => void;
  onConnectionChange?: (live: boolean, state: ConnectionState) => void;
  onRecordingSaved?: (filePath: string) => void;
  onRecordingError?: (message: string) => void;
  className?: string;
}

interface StreamStats {
  fps?: number;
  jitterMs?: number;
  bitrate?: number;
  packetLoss?: number;
  latencyMs?: number;
  resolution?: string;
  codec?: string;
  framesDropped?: number;
}

type ConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed';

type StreamSubscriber = (stream: MediaStream | null, live: boolean) => void;
type StatsSubscriber = (stats: StreamStats) => void;
type StateSubscriber = (state: ConnectionState) => void;

interface InboundVideoSample {
  timestamp: number;
  bytesReceived: number;
  packetsLost: number;
  packetsReceived: number;
  framesDecoded?: number;
}

interface StreamSession {
  deviceId: string;
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  isLive: boolean;
  subscribers: Set<StreamSubscriber>;
  statsSubscribers: Set<StatsSubscriber>;
  stateSubscribers: Set<StateSubscriber>;
  pendingIceCandidates: RTCIceCandidateInit[];
  lastHandledOffer: string | null;
  offerQueue: Promise<void>;
  reconnectAttempts: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectDelayMs: number;
  closeTimer: ReturnType<typeof setTimeout> | null;
  startupTimer: ReturnType<typeof setTimeout> | null;
  disconnectGraceTimer: ReturnType<typeof setTimeout> | null;
  statsInterval: ReturnType<typeof setInterval>;
  lastInboundSample: InboundVideoSample | null;
  state: ConnectionState;
  virtualCamMode: boolean;
  persistent: boolean;
  pcCodecCache: Map<string, string>;
  removeOffer: () => void;
  removeIce: () => void;
}

const streamSessions = new Map<string, StreamSession>();
/** Devices whose SDP offers are currently owned by the background media pipeline. */
const virtualCamOwners = new Map<string, number>();

const BASE_RECONNECT_DELAY_MS = 400;
const MAX_RECONNECT_DELAY_MS = 8000;
const DISCONNECT_GRACE_MS = 3000;
const MAX_ICE_BUFFER = 128;

interface IceServerEntry {
  urls: string[];
  username?: string;
  credential?: string;
}

const FALLBACK_ICE_SERVERS: IceServerEntry[] = [{ urls: ['stun:stun.l.google.com:19302'] }];

// ICE servers are resolved once from the main process (STUN + optional TURN
// configured via TETHERCAM_TURN_URL) and shared across every peer connection.
let iceServersPromise: Promise<IceServerEntry[]> | null = null;
let cachedIceServers: IceServerEntry[] | null = null;

function loadIceServers(): Promise<IceServerEntry[]> {
  if (!iceServersPromise) {
    iceServersPromise = (async () => {
      try {
        const servers = (await window.electronAPI.getIceServers?.()) ?? [];
        if (Array.isArray(servers) && servers.length > 0) {
          cachedIceServers = servers;
          return servers;
        }
      } catch {
        // fall through to STUN-only fallback
      }
      cachedIceServers = FALLBACK_ICE_SERVERS;
      return FALLBACK_ICE_SERVERS;
    })();
  }
  return iceServersPromise;
}

function getRtcConfiguration(): RTCConfiguration {
  // Direct LAN host candidates are all that's needed for same-network use.
  // STUN (and optional TURN) is included as a fallback for routed/hotspot
  // networks, but we do not depend on it (offline setups still connect via
  // host candidates).
  return {
    iceServers: (cachedIceServers ?? FALLBACK_ICE_SERVERS).map((server) => ({
      urls: server.urls,
      ...(server.username ? { username: server.username } : {}),
      ...(server.credential ? { credential: server.credential } : {}),
    })),
    iceCandidatePoolSize: 2,
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
  };
}

function isActiveSession(session: StreamSession): boolean {
  return streamSessions.get(session.deviceId) === session;
}

function setState(session: StreamSession, state: ConnectionState): void {
  if (session.state === state) return;
  session.state = state;
  for (const subscriber of session.stateSubscribers) subscriber(state);
}

function notifySession(session: StreamSession): void {
  for (const subscriber of session.subscribers) subscriber(session.stream, session.isLive);
}

function disposePeer(session: StreamSession): void {
  const pc = session.pc;
  if (!pc) return;
  pc.ontrack = null;
  pc.onicecandidate = null;
  pc.onconnectionstatechange = null;
  pc.oniceconnectionstatechange = null;
  pc.onicegatheringstatechange = null;
  pc.onsignalingstatechange = null;
  try {
    pc.close();
  } catch {
    // already closed
  }
  session.pc = null;
}

function teardownSession(session: StreamSession): void {
  clearTimeout(session.startupTimer ?? undefined);
  clearTimeout(session.reconnectTimer ?? undefined);
  clearTimeout(session.closeTimer ?? undefined);
  clearTimeout(session.disconnectGraceTimer ?? undefined);
  clearInterval(session.statsInterval);
  session.startupTimer = null;
  session.reconnectTimer = null;
  session.closeTimer = null;
  session.disconnectGraceTimer = null;
  session.removeOffer();
  session.removeIce();
  disposePeer(session);
  session.stream?.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // ignore
    }
  });
  session.stream = null;
  session.isLive = false;
  session.pendingIceCandidates = [];
  session.lastHandledOffer = null;
  streamSessions.delete(session.deviceId);
}

function closeSession(deviceId: string): void {
  const session = streamSessions.get(deviceId);
  if (!session) return;
  teardownSession(session);
}

function hasExternalSubscriber(session: StreamSession): boolean {
  return session.subscribers.size > 0;
}

function scheduleReconnect(session: StreamSession, immediate = false): void {
  if (!isActiveSession(session)) return;
  if (!hasExternalSubscriber(session) && !session.persistent) return;
  if (session.virtualCamMode) return;
  if (session.reconnectTimer) return;

  session.reconnectAttempts += 1;
  // Exponential backoff with jitter so multiple renderers don't stampede.
  const exp = Math.min(
    MAX_RECONNECT_DELAY_MS,
    BASE_RECONNECT_DELAY_MS * 2 ** Math.min(session.reconnectAttempts - 1, 5),
  );
  const delay = immediate ? 50 : Math.round(exp * (0.75 + Math.random() * 0.5));
  session.reconnectDelayMs = delay;
  setState(session, 'reconnecting');
  session.reconnectTimer = setTimeout(() => {
    session.reconnectTimer = null;
    if (!isActiveSession(session)) return;
    if (session.virtualCamMode) return;
    recreatePeer(session);
  }, delay);
}

function createPeer(session: StreamSession): RTCPeerConnection {
  void loadIceServers();
  const pc = new RTCPeerConnection(getRtcConfiguration());
  session.pc = pc;
  session.pendingIceCandidates = [];
  session.lastHandledOffer = null;
  session.lastInboundSample = null;

  pc.ontrack = (event) => {
    if (!isActiveSession(session) || session.pc !== pc) return;
    if (event.streams[0]) {
      session.stream = event.streams[0];
    } else if (!session.stream) {
      session.stream = new MediaStream([event.track]);
    } else if (!session.stream.getTracks().some((track) => track.id === event.track.id)) {
      session.stream.addTrack(event.track);
    }

    event.track.onunmute = () => {
      if (session.stream) notifySession(session);
    };
    event.track.onended = () => {
      if (session.pc !== pc) return;
      if (event.track.kind === 'video') {
        session.isLive = false;
        notifySession(session);
        scheduleReconnect(session);
      }
    };

    if (event.track.kind === 'video') {
      session.isLive = true;
      session.reconnectAttempts = 0;
      clearTimeout(session.startupTimer ?? undefined);
      session.startupTimer = null;
      setState(session, 'connected');
      notifySession(session);
    } else {
      notifySession(session);
    }
  };

  pc.onconnectionstatechange = () => {
    if (!isActiveSession(session) || session.pc !== pc) return;
    const state = pc.connectionState;
    if (state === 'connected') {
      session.reconnectAttempts = 0;
      clearTimeout(session.reconnectTimer ?? undefined);
      session.reconnectTimer = null;
      clearTimeout(session.disconnectGraceTimer ?? undefined);
      session.disconnectGraceTimer = null;
      setState(session, 'connected');
    } else if (state === 'disconnected') {
      // A disconnected peer often recovers on its own (transient Wi-Fi blip).
      // Give it a short grace period before forcing a full renegotiation.
      setState(session, 'reconnecting');
      if (!session.disconnectGraceTimer) {
        session.disconnectGraceTimer = setTimeout(() => {
          session.disconnectGraceTimer = null;
          if (!isActiveSession(session) || session.pc !== pc) return;
          if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
            scheduleReconnect(session);
          }
        }, DISCONNECT_GRACE_MS);
      }
    } else if (state === 'failed') {
      setState(session, 'failed');
      scheduleReconnect(session);
    }
  };

  pc.onicecandidate = (event) => {
    if (!event.candidate || !isActiveSession(session)) return;
    // Only forward candidates that are actually usable.
    const candidate = event.candidate.toJSON();
    if (!candidate.candidate) return;
    void window.electronAPI.sendCommand(session.deviceId, 'ice-candidate', candidate);
  };

  pc.oniceconnectionstatechange = () => {
    if (session.pc !== pc) return;
    if (pc.iceConnectionState === 'failed') {
      try {
        pc.restartIce();
      } catch {
        // not supported
      }
      scheduleReconnect(session);
    }
  };

  return pc;
}

function recreatePeer(session: StreamSession): void {
  if (!isActiveSession(session)) return;
  if (session.virtualCamMode) return;
  disposePeer(session);
  session.stream = null;
  session.isLive = false;
  notifySession(session);
  setState(session, 'connecting');
  createPeer(session);
  void window.electronAPI.sendCommand(session.deviceId, 'request-stream', {});
}

async function flushPendingIceCandidates(session: StreamSession): Promise<void> {
  const pc = session.pc;
  if (!pc || !pc.remoteDescription) return;
  const pending = session.pendingIceCandidates;
  session.pendingIceCandidates = [];
  for (const candidate of pending) {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (error) {
      console.warn('[StreamReceiver] Failed to apply queued ICE candidate:', error);
    }
  }
}

async function applyOffer(session: StreamSession, sdp: string): Promise<void> {
  if (!sdp || !isActiveSession(session)) return;
  if (session.virtualCamMode) return;
  if (session.lastHandledOffer === sdp) return;

  const pc = session.pc;
  if (!pc) return;
  if (pc.signalingState !== 'stable') {
    // Retry shortly; a previous negotiation is still in flight.
    setTimeout(() => {
      if (isActiveSession(session) && session.pc === pc) {
        void applyOffer(session, sdp).catch(() => {});
      }
    }, 150);
    return;
  }

  session.lastHandledOffer = sdp;
  try {
    await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp }));
    await flushPendingIceCandidates(session);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (answer.sdp) {
      await window.electronAPI.sendCommand(session.deviceId, 'sdp-answer', answer.sdp);
    }
    await window.electronAPI.clearPendingOffer(session.deviceId);
  } catch (error) {
    session.lastHandledOffer = null;
    console.error('[StreamReceiver] Failed to apply SDP offer:', error);
    if (isActiveSession(session) && session.pc === pc) {
      scheduleReconnect(session);
    }
  }
}

function publishInboundStats(
  session: StreamSession,
  report: RTCInboundRtpStreamStats & { kind?: string; mediaType?: string },
): void {
  const timestamp = typeof report.timestamp === 'number' ? report.timestamp : Date.now();
  const bytesReceived = report.bytesReceived ?? 0;
  const packetsLost = report.packetsLost ?? 0;
  const packetsReceived = report.packetsReceived ?? 0;
  const previous = session.lastInboundSample;
  session.lastInboundSample = {
    timestamp,
    bytesReceived,
    packetsLost,
    packetsReceived,
    framesDecoded: report.framesDecoded,
  };

  const stats: StreamStats = {
    fps:
      typeof report.framesPerSecond === 'number'
        ? Math.round(report.framesPerSecond * 10) / 10
        : undefined,
    jitterMs:
      typeof report.jitter === 'number' ? Math.round(report.jitter * 1000 * 10) / 10 : undefined,
    packetLoss:
      packetsLost + packetsReceived > 0
        ? Math.round((packetsLost / (packetsLost + packetsReceived)) * 1000) / 10
        : undefined,
    framesDropped:
      typeof report.framesDropped === 'number' ? report.framesDropped : undefined,
  };

  if (previous && timestamp > previous.timestamp && bytesReceived >= previous.bytesReceived) {
    const elapsedMs = timestamp - previous.timestamp;
    stats.bitrate = Math.round(((bytesReceived - previous.bytesReceived) * 8) / elapsedMs);
  }

  const frameWidth = (report as RTCInboundRtpStreamStats & { frameWidth?: number }).frameWidth;
  const frameHeight = (report as RTCInboundRtpStreamStats & { frameHeight?: number }).frameHeight;
  if (frameWidth && frameHeight) {
    stats.resolution = `${frameWidth}x${frameHeight}`;
  }
  const codecId = (report as RTCInboundRtpStreamStats & { codecId?: string }).codecId;
  if (codecId) {
    const codecReport = session.pcCodecCache?.get(codecId);
    if (codecReport) stats.codec = codecReport;
  }
  if (typeof report.totalDecodeTime === 'number' && typeof report.framesDecoded === 'number') {
    // approximate decode time per frame as latency signal
    if (report.framesDecoded > 0) {
      stats.latencyMs = Math.round((report.totalDecodeTime / report.framesDecoded) * 100000) / 100;
    }
  }

  for (const subscriber of session.statsSubscribers) subscriber(stats);

  // Feed the receiver-measured loss back to the phone so its sender-side
  // adaptive bitrate controller can back off without renegotiating.
  if (typeof stats.packetLoss === 'number') {
    void window.electronAPI.sendCommand(session.deviceId, 'stream-stats', {
      packetLoss: stats.packetLoss,
      fps: stats.fps,
      bitrate: stats.bitrate,
      jitterMs: stats.jitterMs,
      latencyMs: stats.latencyMs,
    });
  }
}

function getOrCreateSession(deviceId: string): StreamSession {
  const existing = streamSessions.get(deviceId);
  if (existing) {
    clearTimeout(existing.closeTimer ?? undefined);
    existing.closeTimer = null;
    return existing;
  }

  const session = {} as StreamSession;
  session.deviceId = deviceId;
  session.pc = null;
  session.stream = null;
  session.isLive = false;
  session.subscribers = new Set();
  session.statsSubscribers = new Set();
  session.stateSubscribers = new Set();
  session.pendingIceCandidates = [];
  session.lastHandledOffer = null;
  session.offerQueue = Promise.resolve();
  session.reconnectAttempts = 0;
  session.reconnectTimer = null;
  session.reconnectDelayMs = BASE_RECONNECT_DELAY_MS;
  session.closeTimer = null;
  session.startupTimer = null;
  session.disconnectGraceTimer = null;
  session.lastInboundSample = null;
  session.state = 'idle';
  session.virtualCamMode = false;
  session.persistent = false;
  session.pcCodecCache = new Map();
  session.removeOffer = () => {};
  session.removeIce = () => {};
  session.statsInterval = setInterval(async () => {
    const pc = session.pc;
    if (!isActiveSession(session) || !pc || pc.connectionState !== 'connected') return;
    try {
      const reports = await pc.getStats();
      const codecCache = session.pcCodecCache;
      reports.forEach((report) => {
        if (report.type === 'codec') {
          const codec = report as RTCStats & { mimeType?: string };
          if (codec.mimeType) codecCache?.set(report.id, codec.mimeType.split('/')[1] ?? codec.mimeType);
        }
      });
      reports.forEach((report) => {
        if (report.type === 'inbound-rtp') {
          const kind = (report as RTCInboundRtpStreamStats & { kind?: string }).kind;
          const mediaType = (report as { mediaType?: string }).mediaType;
          if (kind === 'video' || mediaType === 'video') {
            publishInboundStats(session, report as RTCInboundRtpStreamStats);
          }
        }
      });
    } catch {
      // Peer can close while a stats request is in flight.
    }
  }, 1500);

  streamSessions.set(deviceId, session);

  session.removeOffer = window.electronAPI.onSdpOffer((data) => {
    if (data.deviceId !== deviceId && data.clientIp !== deviceId) return;
    if (session.virtualCamMode) return;
    session.offerQueue = session.offerQueue
      .then(() => applyOffer(session, data.sdp))
      .catch((error) => console.error('[StreamReceiver] Offer queue failed:', error));
  });

  session.removeIce = window.electronAPI.onIceCandidate(async (data) => {
    if (!isActiveSession(session) || session.virtualCamMode) return;
    if (data.deviceId !== deviceId && data.clientIp !== deviceId) return;
    const pc = session.pc;
    if (!pc) return;
    try {
      if (!pc.remoteDescription) {
        if (session.pendingIceCandidates.length >= MAX_ICE_BUFFER) {
          session.pendingIceCandidates.shift();
        }
        session.pendingIceCandidates.push(data.candidate);
        return;
      }
      await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
    } catch (error) {
      console.warn('[StreamReceiver] Failed to add ICE candidate:', error);
    }
  });

  void window.electronAPI
    .getPendingOffer(deviceId)
    .then((pending) => {
      if (pending && isActiveSession(session) && !session.virtualCamMode) {
        session.offerQueue = session.offerQueue
          .then(() => applyOffer(session, pending.sdp))
          .catch(() => {});
      }
    })
    .catch(() => {});

  return session;
}

/** Claim or release a device for the background virtual-camera pipeline. */
function setVirtualCamOwner(deviceId: string, owned: boolean): void {
  const current = virtualCamOwners.get(deviceId) ?? 0;
  const next = owned ? current + 1 : Math.max(0, current - 1);
  if (next === 0) virtualCamOwners.delete(deviceId);
  else virtualCamOwners.set(deviceId, next);
}

function isVirtualCamOwned(deviceId: string): boolean {
  return (virtualCamOwners.get(deviceId) ?? 0) > 0;
}

const StreamReceiver: React.FC<StreamReceiverProps> = ({
  deviceId,
  deviceName,
  isVirtualCamActive = false,
  isRecording = false,
  muted = true,
  enableSnapshots = true,
  persistent = false,
  onStatsUpdate,
  onConnectionChange,
  onRecordingSaved,
  onRecordingError,
  className,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<BlobPart[]>([]);
  const recordingMimeRef = useRef<string>('video/webm');
  const [isLive, setIsLive] = useState(false);
  const [activeStream, setActiveStream] = useState<MediaStream | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('idle');
  const onStatsUpdateRef = useRef(onStatsUpdate);
  const onConnectionChangeRef = useRef(onConnectionChange);
  const onRecordingSavedRef = useRef(onRecordingSaved);
  const onRecordingErrorRef = useRef(onRecordingError);

  useEffect(() => {
    onStatsUpdateRef.current = onStatsUpdate;
    onConnectionChangeRef.current = onConnectionChange;
    onRecordingSavedRef.current = onRecordingSaved;
    onRecordingErrorRef.current = onRecordingError;
  }, [onStatsUpdate, onConnectionChange, onRecordingSaved, onRecordingError]);

  const stopRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }, []);

  // Main session lifecycle
  useEffect(() => {
    if (isVirtualCamActive) {
      setVirtualCamOwner(deviceId, true);
      const removeOffer = window.electronAPI.onSdpOffer(async (data) => {
        if (data.deviceId !== deviceId && data.clientIp !== deviceId) return;
        try {
          const answerSdp = await window.electronAPI.startVirtualCamera(deviceId, data.sdp);
          if (answerSdp) {
            await window.electronAPI.sendCommand(deviceId, 'sdp-answer', answerSdp);
          }
        } catch (error) {
          console.error('[StreamReceiver] Failed to start background virtual camera:', error);
        }
      });
      const removeIce = window.electronAPI.onIceCandidate(async (data) => {
        if (data.deviceId !== deviceId && data.clientIp !== deviceId) return;
        try {
          await window.electronAPI.getMediaPipelineStats();
        } catch {
          // ignore
        }
      });
      void window.electronAPI.sendCommand(deviceId, 'request-stream', {});
      return () => {
        removeOffer();
        removeIce();
        setVirtualCamOwner(deviceId, false);
      };
    }

    const session = getOrCreateSession(deviceId);
    if (persistent) session.persistent = true;

    const streamSubscriber: StreamSubscriber = (stream, live) => {
      setActiveStream(stream);
      setIsLive(live);
      const video = videoRef.current;
      if (video && video.srcObject !== stream) {
        video.srcObject = stream;
        if (stream) {
          void video.play().catch(() => {});
        }
      }
    };
    const statsSubscriber: StatsSubscriber = (stats) => onStatsUpdateRef.current?.(stats);
    const stateSubscriber: StateSubscriber = (state) => {
      setConnectionState(state);
      onConnectionChangeRef.current?.(session.isLive, state);
    };

    session.subscribers.add(streamSubscriber);
    session.statsSubscribers.add(statsSubscriber);
    session.stateSubscribers.add(stateSubscriber);

    if (isVirtualCamOwned(deviceId) && !isVirtualCamActive) {
      // Another consumer owns the offer negotiation; wait for it to release.
    } else if (!session.pc) {
      createPeer(session);
      setState(session, 'connecting');
      void window.electronAPI.sendCommand(deviceId, 'request-stream', {});
    }

    streamSubscriber(session.stream, session.isLive);

    // If a phone reconnects with a new offer that we missed, nudge it once.
    if (!session.lastHandledOffer && !session.stream) {
      session.startupTimer = setTimeout(() => {
        session.startupTimer = null;
        if (!isActiveSession(session) || session.virtualCamMode) return;
        if (session.state === 'connecting' || session.state === 'reconnecting') {
          scheduleReconnect(session, true);
        }
      }, 6000);
    }

    const removeSnapshot = enableSnapshots
      ? window.electronAPI.onCaptureSnapshotRequest(async (snapshotDeviceId) => {
          if (snapshotDeviceId !== deviceId) return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (!video || !canvas || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
          if (!video.videoWidth || !video.videoHeight) return;

          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const context = canvas.getContext('2d');
          if (!context) return;
          context.drawImage(video, 0, 0);
          const dataUrl = canvas.toDataURL('image/png');
          try {
            const savedPath = await window.electronAPI.saveSnapshot(dataUrl, deviceName);
            console.log('[Snapshot] Saved:', savedPath);
          } catch (error) {
            console.error('[Snapshot] Failed to save:', error);
          }
        })
      : undefined;

    return () => {
      removeSnapshot?.();
      session.subscribers.delete(streamSubscriber);
      session.statsSubscribers.delete(statsSubscriber);
      session.stateSubscribers.delete(stateSubscriber);
      if (session.subscribers.size === 0 && !session.persistent) {
        session.closeTimer = setTimeout(() => closeSession(deviceId), 1500);
      }
    };
  }, [deviceId, deviceName, enableSnapshots, isVirtualCamActive, persistent]);

  // Keep the video element bound to the active stream even if it mounts later.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== activeStream) {
      video.srcObject = activeStream;
      if (activeStream) void video.play().catch(() => {});
    }
  }, [activeStream]);

  // Recording lifecycle
  useEffect(() => {
    if (!isRecording || !activeStream) {
      stopRecording();
      return;
    }
    if (mediaRecorderRef.current?.state === 'recording') return;

    try {
      const supportedMimeTypes = [
        'video/webm; codecs=vp9,opus',
        'video/webm; codecs=vp8,opus',
        'video/webm; codecs=vp9',
        'video/webm; codecs=vp8',
        'video/webm',
      ];
      const mimeType = supportedMimeTypes.find((candidate) => MediaRecorder.isTypeSupported(candidate));
      const recorder = new MediaRecorder(activeStream, mimeType ? { mimeType } : undefined);
      recordingMimeRef.current = recorder.mimeType || mimeType || 'video/webm';
      mediaRecorderRef.current = recorder;
      recordedChunksRef.current = [];

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordedChunksRef.current.push(event.data);
      };
      recorder.onerror = (event) => {
        const error = (event as unknown as { error?: DOMException }).error;
        onRecordingErrorRef.current?.(error?.message ?? 'Recorder error');
      };
      recorder.onstop = () => {
        const chunks = recordedChunksRef.current;
        recordedChunksRef.current = [];
        const blob = new Blob(chunks, { type: recordingMimeRef.current });
        if (mediaRecorderRef.current === recorder) mediaRecorderRef.current = null;
        if (blob.size === 0) return;

        // Persist through the main process so recordings land in the Videos folder.
        void blob
          .arrayBuffer()
          .then((buffer) => window.electronAPI.saveRecording(buffer, deviceName))
          .then((filePath) => {
            onRecordingSavedRef.current?.(filePath);
          })
          .catch((error) => {
            // Fall back to a browser download if the IPC path fails.
            console.warn('[StreamReceiver] Falling back to browser download:', error);
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `TetherCam_Record_${deviceName ?? deviceId}_${Date.now()}.webm`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            onRecordingSavedRef.current?.(anchor.download);
          });
      };
      recorder.start(1000);
    } catch (error) {
      console.error('[StreamReceiver] Error starting MediaRecorder:', error);
      onRecordingErrorRef.current?.(
        error instanceof Error ? error.message : 'Failed to start recording',
      );
    }

    return stopRecording;
  }, [activeStream, deviceId, deviceName, isRecording, stopRecording]);

  useEffect(() => () => stopRecording(), [stopRecording]);

  if (isVirtualCamActive) {
    return (
      <div
        className={`stream-receiver virtual-cam-active-container ${className ?? ''}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          width: '100%',
          background: 'rgba(10, 10, 15, 0.95)',
          textAlign: 'center',
          color: '#fff',
          padding: '24px',
          boxSizing: 'border-box',
        }}
      >
        <div
          className="pulse-broadcast"
          style={{
            width: '64px',
            height: '64px',
            borderRadius: '50%',
            background: 'rgba(16, 185, 129, 0.2)',
            border: '2px solid #10b981',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '1.8rem',
            marginBottom: '16px',
            boxShadow: '0 0 20px rgba(16, 185, 129, 0.4)',
          }}
        >
          📡
        </div>
        <h3 style={{ margin: '0 0 8px 0', fontSize: '1.25rem', fontWeight: 600, color: '#10b981' }}>
          Broadcasting to Virtual Camera
        </h3>
        <p
          className="subtext"
          style={{ fontSize: '0.85rem', color: '#94a3b8', margin: '0 0 20px 0', maxWidth: '300px' }}
        >
          The desktop output pipeline is negotiating the phone feed.
        </p>
        <div
          className="stats-mini"
          style={{
            background: 'rgba(255, 255, 255, 0.03)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: '8px',
            padding: '12px 16px',
            fontSize: '0.78rem',
            textAlign: 'left',
            width: '100%',
            maxWidth: '320px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <div style={{ color: '#94a3b8' }}>
            RTSP: <code style={{ color: '#a5b4fc' }}>tcp://127.0.0.1:8554</code>
          </div>
        </div>
      </div>
    );
  }

  const loadingText =
    connectionState === 'reconnecting'
      ? 'Reconnecting to phone…'
      : connectionState === 'failed'
        ? 'Stream failed — retrying…'
        : 'Waiting for stream...';

  return (
    <div className={`stream-receiver ${className ?? ''}`}>
      {!isLive && (
        <div className="loading-overlay">
          <span>{loadingText}</span>
        </div>
      )}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        className="live-video"
        onLoadedData={() => {
          const video = videoRef.current;
          if (video && video.srcObject instanceof MediaStream) {
            const stream = video.srcObject;
            if (!isLive && stream.getVideoTracks().length > 0) {
              setIsLive(true);
            }
          }
        }}
      />
      <canvas ref={canvasRef} style={{ display: 'none' }} />
    </div>
  );
};

export default StreamReceiver;
