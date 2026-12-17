import { RTCPeerConnection, MediaStreamTrack, RTCRtpCodecParameters, RtpPacket } from 'werift';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { H264RtpPayload } from 'werift';
import { buildIceServers, type MediaPipelineCandidate } from './protocol.js';
import type { AppLogger } from './logger.js';

/**
 * Media pipeline for the desktop "virtual camera" / background output.
 *
 * The mobile app sends H.264 + Opus over WebRTC. This pipeline terminates the
 * peer connection, depacketizes RTP back to elementary streams, and pipes them
 * to ffmpeg for:
 *   - a local RTSP/MPEG-TS broadcast endpoint (tcp://127.0.0.1:8554)
 *   - optional recording to a WebM/Matroska file
 *   - optional platform virtual camera / virtual mic output
 *
 * All external processes are optional: if ffmpeg is missing the pipeline still
 * tracks stream stats and reports a clear error to the UI instead of crashing.
 */

export type MediaPipelineStatus =
  | 'idle'
  | 'negotiating'
  | 'connected'
  | 'streaming'
  | 'stopped'
  | 'error';

export interface MediaPipelineStats {
  status: MediaPipelineStatus;
  videoBytes: number;
  audioBytes: number;
  videoFrames: number;
  audioFrames: number;
  bytesPerSecond: number;
  recordingPath: string | null;
  rtspUrl: string | null;
  error: string | null;
}

export interface MediaPipelineOptions {
  logger?: AppLogger;
  /** Override ffmpeg binary path (useful for tests/custom installs). */
  ffmpegPath?: string;
  rtspPort?: number;
  enableVirtualCamera?: boolean;
  /** Overrides for ICE servers (defaults to buildIceServers()). */
  iceServers?: { urls: string[]; username?: string; credential?: string }[];
}

const H264_CODEC = new RTCRtpCodecParameters({
  mimeType: 'video/H264',
  clockRate: 90000,
  payloadType: 102,
  rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }, { type: 'goog-remb' }],
  direction: 'all',
});

const OPUS_CODEC = new RTCRtpCodecParameters({
  mimeType: 'audio/OPUS',
  clockRate: 48000,
  payloadType: 111,
  channels: 2,
  direction: 'all',
});

function resolveFfmpegPath(override?: string): string | null {
  if (override && existsSync(override)) return override;
  const envPath = process.env.FFMPEG_PATH;
  if (envPath && existsSync(envPath)) return envPath;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const staticPath = require('ffmpeg-static') as string | null;
    if (staticPath && existsSync(staticPath)) return staticPath;
  } catch {
    // ffmpeg-static may not be installed (binaries are downloaded at install time)
  }
  return null;
}

export class MediaPipeline extends EventEmitter {
  private iceServers: { urls: string[]; username?: string; credential?: string }[];
  private pc: RTCPeerConnection | null = null;

  private ffmpegVideo: ReturnType<typeof spawn> | null = null;
  private ffmpegAudio: ReturnType<typeof spawn> | null = null;
  private recordingProcess: ReturnType<typeof spawn> | null = null;
  private recordingPath: string | null = null;

  private status: MediaPipelineStatus = 'idle';
  private error: string | null = null;
  private videoBytes = 0;
  private audioBytes = 0;
  private videoFrames = 0;
  private audioFrames = 0;
  private lastBitrateSample = { time: Date.now(), bytes: 0 };
  private bytesPerSecond = 0;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private logger?: AppLogger;
  private ffmpegPathOverride?: string;
  private rtspPort: number;
  private enableVirtualCamera: boolean;
  private videoCodecName = 'h264';
  private h264Fragment: Buffer | undefined;

  constructor(options: MediaPipelineOptions = {}) {
    super();
    this.iceServers = options.iceServers ?? buildIceServers();
    this.logger = options.logger;
    this.ffmpegPathOverride = options.ffmpegPath;
    this.rtspPort = options.rtspPort ?? 8554;
    this.enableVirtualCamera = options.enableVirtualCamera ?? true;
  }

  private log(message: string): void {
    if (this.logger) this.logger.info(`[MediaPipeline] ${message}`);
    else console.log(`[MediaPipeline] ${message}`);
  }

  private warn(message: string): void {
    if (this.logger) this.logger.warn(`[MediaPipeline] ${message}`);
    else console.warn(`[MediaPipeline] ${message}`);
  }

  private setStatus(status: MediaPipelineStatus, error: string | null = null): void {
    this.status = status;
    this.error = error;
    this.emit('status', this.getStats());
  }

  getStatus(): MediaPipelineStatus {
    return this.status;
  }

  getStats(): MediaPipelineStats {
    return {
      status: this.status,
      videoBytes: this.videoBytes,
      audioBytes: this.audioBytes,
      videoFrames: this.videoFrames,
      audioFrames: this.audioFrames,
      bytesPerSecond: this.bytesPerSecond,
      recordingPath: this.recordingPath,
      rtspUrl: `tcp://127.0.0.1:${this.rtspPort}`,
      error: this.error,
    };
  }

  /**
   * Accept an SDP offer from the phone and return the SDP answer.
   * Tracks received on the connection are forwarded to ffmpeg.
   */
  async createPeerConnection(offer: string): Promise<string> {
    this.stop();
    this.error = null;
    this.setStatus('negotiating');

    // werift takes one URL per entry, so flatten the shared ICE list.
    const iceServers = this.iceServers.flatMap((server) =>
      server.urls.map((url) => ({
        urls: url,
        ...(server.username ? { username: server.username } : {}),
        ...(server.credential ? { credential: server.credential } : {}),
      })),
    );
    const pc = new RTCPeerConnection({
      iceServers,
      codecs: {
        video: [H264_CODEC],
        audio: [OPUS_CODEC],
      },
    });
    this.pc = pc;

    pc.onTrack.subscribe((track) => {
      if (this.pc !== pc) return;
      if (track.kind === 'video') {
        this.videoCodecName = (track.codec?.name ?? 'h264').toLowerCase();
        this.attachVideoTrack(track);
      } else if (track.kind === 'audio') {
        this.attachAudioTrack(track);
      }
    });

    pc.onIceCandidate.subscribe((candidate) => {
      if (this.pc !== pc || !candidate) return;
      this.emit('local-candidate', {
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid ?? undefined,
        sdpMLineIndex: candidate.sdpMLineIndex ?? undefined,
        usernameFragment: candidate.usernameFragment ?? undefined,
      } satisfies MediaPipelineCandidate);
    });

    pc.connectionStateChange.subscribe((state) => {
      if (this.pc !== pc) return;
      if (state === 'connected') {
        this.setStatus('connected');
      } else if (state === 'failed' || state === 'disconnected' || state === 'closed') {
        if (this.status !== 'stopped') {
          this.setStatus(state === 'failed' ? 'error' : 'stopped', state === 'failed' ? 'WebRTC connection failed' : null);
        }
      }
    });

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offer });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      const localSdp = pc.localDescription?.sdp ?? answer.sdp;
      if (!localSdp) throw new Error('Peer connection produced an empty answer SDP');

      this.startStatsTimer();
      return localSdp;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.warn(`Negotiation failed: ${message}`);
      this.stop();
      this.setStatus('error', message);
      throw err;
    }
  }

  /** Adds a remote ICE candidate coming from the phone via signaling. */
  async addRemoteIceCandidate(candidate: MediaPipelineCandidate): Promise<void> {
    if (!this.pc) return;
    try {
      await this.pc.addIceCandidate(candidate);
    } catch (err) {
      this.warn(`Failed to add remote ICE candidate: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private attachVideoTrack(track: MediaStreamTrack): void {
    const codecName = this.videoCodecName;
    track.onReceiveRtp.subscribe((rtp: RtpPacket) => {
      if (this.pc === null) return;
      this.videoBytes += rtp.payload.length;
      this.videoFrames += 1;
      if (this.status === 'connected') this.setStatus('streaming');
      this.pumpVideoRtp(rtp, codecName);
    });
  }

  private attachAudioTrack(track: MediaStreamTrack): void {
    track.onReceiveRtp.subscribe((rtp: RtpPacket) => {
      if (this.pc === null) return;
      this.audioBytes += rtp.payload.length;
      this.audioFrames += 1;
      this.pumpAudioRtp(rtp);
    });
  }

  private pumpVideoRtp(rtp: RtpPacket, codecName: string): void {
    if (!this.ensureVideoProcess()) return;
    if (codecName === 'h264') {
      const data = this.depacketizeH264(rtp);
      if (data && data.length > 0) {
        this.writeToProcess(this.ffmpegVideo, data);
        this.writeToProcess(this.recordingProcess, data);
      }
      return;
    }
    // Fallback: forward raw RTP payloads when the codec is not H.264.
    this.writeToProcess(this.ffmpegVideo, rtp.payload);
  }

  private depacketizeH264(rtp: RtpPacket): Buffer | null {
    try {
      const payload = rtp.payload;
      if (!payload || payload.length < 1) return null;
      const parsed = H264RtpPayload.deSerialize(payload, this.h264Fragment);
      this.h264Fragment = parsed.fragment ?? undefined;
      if (!parsed.payload) return null;
      return parsed.payload;
    } catch {
      return null;
    }
  }

  private pumpAudioRtp(rtp: RtpPacket): void {
    if (!this.ensureAudioProcess()) return;
    this.writeToProcess(this.ffmpegAudio, rtp.payload);
  }

  private writeToProcess(proc: ReturnType<typeof spawn> | null, data: Buffer): void {
    const stdin = proc?.stdin;
    if (!stdin || stdin.destroyed) return;
    try {
      stdin.write(data);
    } catch {
      // process may have exited
    }
  }

  private ensureVideoProcess(): boolean {
    if (this.ffmpegVideo && !this.ffmpegVideo.killed) return true;
    const ffmpeg = resolveFfmpegPath(this.ffmpegPathOverride);
    if (!ffmpeg) {
      this.warnOnce('ffmpeg binary not found; virtual camera output disabled');
      return false;
    }
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'h264',
      '-i', 'pipe:0',
      '-c:v', 'copy',
      '-f', 'mpegts',
      `tcp://127.0.0.1:${this.rtspPort}?listen`,
    ];
    if (this.enableVirtualCamera) {
      // Add a best-effort virtual camera sink after the primary output.
      const platform = process.platform;
      if (platform === 'linux' && existsSync('/dev/video10')) {
        args.push('-map', '0:v', '-f', 'v4l2', '/dev/video10');
      }
    }
    const proc = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) this.warn(`ffmpeg(video): ${text}`);
    });
    proc.on('error', (err) => {
      this.warn(`ffmpeg video process error: ${err.message}`);
    });
    proc.on('exit', () => {
      if (this.ffmpegVideo === proc) this.ffmpegVideo = null;
    });
    this.ffmpegVideo = proc;
    return true;
  }

  private ensureAudioProcess(): boolean {
    if (this.ffmpegAudio && !this.ffmpegAudio.killed) return true;
    const ffmpeg = resolveFfmpegPath(this.ffmpegPathOverride);
    if (!ffmpeg) {
      this.warnOnce('ffmpeg binary not found; audio output disabled');
      return false;
    }
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'ogg',
      '-i', 'pipe:0',
      '-c:a', 'pcm_s16le',
      '-f', 'null',
      '-',
    ];
    const proc = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) this.warn(`ffmpeg(audio): ${text}`);
    });
    proc.on('error', (err) => {
      this.warn(`ffmpeg audio process error: ${err.message}`);
    });
    proc.on('exit', () => {
      if (this.ffmpegAudio === proc) this.ffmpegAudio = null;
    });
    this.ffmpegAudio = proc;
    return true;
  }

  private warnedOnce = new Set<string>();
  private warnOnce(message: string): void {
    if (this.warnedOnce.has(message)) return;
    this.warnedOnce.add(message);
    this.warn(message);
  }

  /** Start recording the incoming video stream to a WebM file. */
  async startRecording(outputPath?: string): Promise<string | null> {
    const ffmpeg = resolveFfmpegPath(this.ffmpegPathOverride);
    if (!ffmpeg) {
      this.warn('Cannot record: ffmpeg binary not found');
      return null;
    }
    if (this.recordingProcess) return this.recordingPath;

    const dir = path.join(tmpdir(), 'tethercam-recordings');
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      // ignore
    }
    const target = outputPath ?? path.join(dir, `tethercam-${randomUUID()}.webm`);
    this.recordingPath = target;

    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'h264',
      '-i', 'pipe:0',
      '-c:v', 'copy',
      '-f', 'matroska',
      target,
    ];
    const proc = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) this.warn(`ffmpeg(record): ${text}`);
    });
    proc.on('exit', () => {
      if (this.recordingProcess === proc) this.recordingProcess = null;
    });
    this.recordingProcess = proc;
    this.log(`Recording started: ${target}`);
    return target;
  }

  async stopRecording(): Promise<string | null> {
    const proc = this.recordingProcess;
    this.recordingProcess = null;
    if (proc && !proc.killed) {
      try {
        proc.stdin?.end();
      } catch {
        // ignore
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 2000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    const pathOut = this.recordingPath;
    this.recordingPath = null;
    return pathOut;
  }

  private startStatsTimer(): void {
    if (this.statsTimer) return;
    this.statsTimer = setInterval(() => {
      const now = Date.now();
      const total = this.videoBytes + this.audioBytes;
      const elapsed = (now - this.lastBitrateSample.time) / 1000;
      if (elapsed > 0) {
        const delta = total - this.lastBitrateSample.bytes;
        this.bytesPerSecond = Math.max(0, Math.round((delta * 8) / elapsed / 1000));
      }
      this.lastBitrateSample = { time: now, bytes: total };
      this.emit('stats', this.getStats());
    }, 1000);
  }

  /** Full teardown of the peer connection, ffmpeg processes and timers. */
  stop(): void {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    void this.stopRecording();
    for (const proc of [this.ffmpegVideo, this.ffmpegAudio]) {
      if (proc && !proc.killed) {
        try {
          proc.stdin?.end();
        } catch {
          // ignore
        }
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
    this.ffmpegVideo = null;
    this.ffmpegAudio = null;
    if (this.pc) {
      const pc = this.pc;
      this.pc = null;
      try {
        void pc.close();
      } catch {
        // ignore
      }
    }
    this.videoBytes = 0;
    this.audioBytes = 0;
    this.videoFrames = 0;
    this.audioFrames = 0;
    this.bytesPerSecond = 0;
    this.h264Fragment = undefined;
    this.setStatus('stopped');
  }
}
