import { contextBridge, ipcRenderer } from 'electron';

export interface DeviceInfo {
  id: string;
  clientId?: string;
  name: string;
  model: string;
  platform: 'android' | 'ios';
  ip: string;
  connectionType: 'wifi' | 'usb' | 'hotspot' | 'bluetooth';
  status: 'connected' | 'connecting' | 'disconnected' | 'buffering';
  connectedAt?: string;
  lastSeenAt?: string;
  streamSettings: {
    resolution: string;
    fps: number;
    bitrate: number;
    codec: string;
    orientation?: string;
  };
  battery: number | null;
  temperature: number | null;
  appVersion?: string;
  protocolVersion?: number;
  capabilities?: string[];
  stats?: StreamStats;
}

export interface StreamStats {
  deviceId?: string;
  fps?: number;
  latencyMs?: number;
  resolution?: string;
  jitterMs?: number;
  bitrate?: number;
  packetLoss?: number;
  codec?: string;
  framesDropped?: number;
}

export interface IceCandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface SdpOfferEvent {
  deviceId?: string;
  clientIp?: string;
  sdp: string;
}

export interface IceCandidateEvent {
  deviceId?: string;
  clientIp?: string;
  candidate: IceCandidatePayload;
}

export interface IceServerEntry {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface UsbDevice {
  id: string;
  model?: string;
  manufacturer?: string;
  status?: string;
  authorized?: boolean;
}

export interface ServerInfo {
  port: number;
  addresses: string[];
  usableAddresses: string[];
  primaryAddress: string;
  pairingToken: string;
  hostname: string;
  protocolVersion: number;
  platform: string;
  appVersion: string;
}

export interface AppInfo {
  version: string;
  name: string;
  protocolVersion: number;
  logPath: string | null;
  userData: string;
}

export interface DiscoveredPhone {
  name: string;
  ip: string;
  port: number;
  lastSeen: number;
  role: 'mobile' | 'desktop' | 'unknown';
  invitePort: number;
  bluetoothAddress?: string;
  source?: 'mdns' | 'subnet' | 'manual';
}

export interface InviteResult {
  ok: boolean;
  error?: string;
  invitePort?: number;
}

export interface PhoneProbeResult {
  reachable: boolean;
  name?: string;
  model?: string;
  invitePort?: number;
}

export interface MediaPipelineStats {
  status: 'idle' | 'negotiating' | 'connected' | 'streaming' | 'stopped' | 'error';
  videoBytes: number;
  audioBytes: number;
  videoFrames: number;
  audioFrames: number;
  bytesPerSecond: number;
  recordingPath: string | null;
  rtspUrl: string | null;
  error: string | null;
}

function on<T extends unknown[]>(channel: string, callback: (...args: T) => void) {
  const listener = (_event: Electron.IpcRendererEvent, ...args: T) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const electronAPI = {
  // Device management
  getDevices: (): Promise<DeviceInfo[]> => ipcRenderer.invoke('get-devices'),
  getServerInfo: (): Promise<ServerInfo> => ipcRenderer.invoke('get-server-info'),
  getIceServers: (): Promise<IceServerEntry[]> => ipcRenderer.invoke('get-ice-servers'),
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('get-app-info'),
  getConnectionUrl: (): Promise<string> => ipcRenderer.invoke('get-connection-url'),
  getAllAddresses: (): Promise<string[]> => ipcRenderer.invoke('get-all-addresses'),
  getUsableAddresses: (): Promise<string[]> => ipcRenderer.invoke('get-usable-addresses'),
  disconnectDevice: (deviceId: string): Promise<boolean> =>
    ipcRenderer.invoke('disconnect-device', deviceId),
  getUsbDevices: (): Promise<UsbDevice[]> => ipcRenderer.invoke('get-usb-devices'),
  isAdbAvailable: (): Promise<boolean> => ipcRenderer.invoke('is-adb-available'),
  enableUsbForwarding: (deviceId: string): Promise<boolean> =>
    ipcRenderer.invoke('enable-usb-forwarding', deviceId),
  disableUsbForwarding: (deviceId: string): Promise<boolean> =>
    ipcRenderer.invoke('disable-usb-forwarding', deviceId),
  launchPhoneApp: (deviceId: string): Promise<boolean> =>
    ipcRenderer.invoke('launch-phone-app', deviceId),
  getDiagnosticLogs: (): Promise<string[]> => ipcRenderer.invoke('get-diagnostic-logs'),
  getLogPath: (): Promise<string | null> => ipcRenderer.invoke('get-log-path'),
  getPairingToken: (): Promise<string> => ipcRenderer.invoke('get-pairing-token'),
  rotatePairingToken: (): Promise<string> => ipcRenderer.invoke('rotate-pairing-token'),

  // Media pipeline / outputs
  startVirtualCamera: (deviceId: string, offer: string): Promise<string> =>
    ipcRenderer.invoke('start-virtual-camera', deviceId, offer),
  stopVirtualCamera: (): Promise<boolean> => ipcRenderer.invoke('stop-virtual-camera'),
  getMediaPipelineStats: (): Promise<MediaPipelineStats | null> =>
    ipcRenderer.invoke('get-media-pipeline-stats'),
  startRecording: (deviceId: string, outputPath?: string): Promise<string | null> =>
    ipcRenderer.invoke('start-recording', deviceId, outputPath),
  stopRecording: (): Promise<string | null> => ipcRenderer.invoke('stop-recording'),
  captureSnapshot: (deviceId: string): Promise<boolean> =>
    ipcRenderer.invoke('capture-snapshot', deviceId),
  saveSnapshot: (dataUrl: string, suggestedName?: string): Promise<string> =>
    ipcRenderer.invoke('save-snapshot', dataUrl, suggestedName),
  saveRecording: (data: ArrayBuffer, suggestedName?: string): Promise<string> =>
    ipcRenderer.invoke('save-recording', data, suggestedName),
  showItemInFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('show-item-in-folder', filePath),

  // Signaling helpers
  getPendingOffer: (
    deviceId: string,
  ): Promise<{ sdp: string; clientIp: string } | null> =>
    ipcRenderer.invoke('get-pending-offer', deviceId),
  clearPendingOffer: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke('clear-pending-offer', deviceId),

  // Discovery / pairing
  getDiscoveredDevices: (): Promise<DiscoveredPhone[]> =>
    ipcRenderer.invoke('get-discovered-devices'),
  scanForDevices: (options?: { subnet?: boolean }): Promise<DiscoveredPhone[]> =>
    ipcRenderer.invoke('scan-for-devices', options),
  invitePhone: (phoneIp: string): Promise<InviteResult> =>
    ipcRenderer.invoke('invite-phone', phoneIp),
  probePhone: (phoneIp: string): Promise<boolean> =>
    ipcRenderer.invoke('probe-phone', phoneIp),
  probePhoneDetails: (phoneIp: string): Promise<PhoneProbeResult> =>
    ipcRenderer.invoke('probe-phone-details', phoneIp),

  // Projector management
  openProjector: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke('open-projector', deviceId),
  closeProjector: (): Promise<void> => ipcRenderer.invoke('close-projector'),
  toggleProjectorAlwaysOnTop: (): Promise<boolean> =>
    ipcRenderer.invoke('toggle-projector-always-on-top'),
  resizeProjector: (width: number, height: number): Promise<void> =>
    ipcRenderer.invoke('resize-projector', width, height),
  snapProjector: (
    position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right',
  ): Promise<void> => ipcRenderer.invoke('snap-projector', position),
  minimizeProjector: (): Promise<void> => ipcRenderer.invoke('minimize-projector'),

  // Remote control
  sendCommand: (deviceId: string, command: string, payload?: unknown): Promise<boolean> =>
    ipcRenderer.invoke('send-command', deviceId, command, payload),
  broadcastCommand: (command: string, payload?: unknown): Promise<number> =>
    ipcRenderer.invoke('broadcast-command', command, payload),

  // Event listeners
  onDeviceConnected: (callback: (device: DeviceInfo) => void) =>
    on<[DeviceInfo]>('device-connected', callback),
  onDeviceDiscovered: (callback: (device: DiscoveredPhone) => void) =>
    on<[DiscoveredPhone]>('device-discovered', callback),
  onDeviceLost: (callback: (id: string) => void) => on<[string]>('device-lost', callback),
  onDeviceDisconnected: (callback: (deviceId: string) => void) =>
    on<[string]>('device-disconnected', callback),
  onDeviceUpdated: (callback: (device: DeviceInfo) => void) =>
    on<[DeviceInfo]>('device-updated', callback),
  onStreamStats: (callback: (stats: StreamStats) => void) =>
    on<[StreamStats]>('stream-stats', callback),
  onSdpOffer: (callback: (data: SdpOfferEvent) => void) =>
    on<[SdpOfferEvent]>('sdp-offer', callback),
  onIceCandidate: (callback: (data: IceCandidateEvent) => void) =>
    on<[IceCandidateEvent]>('ice-candidate', callback),
  onDiagnosticLog: (callback: (line: string) => void) => on<[string]>('diagnostic-log', callback),
  onCaptureSnapshotRequest: (callback: (deviceId: string) => void) =>
    on<[string]>('capture-snapshot-request', callback),
  onVirtualCamStatus: (callback: (stats: MediaPipelineStats) => void) =>
    on<[MediaPipelineStats]>('virtual-cam-status', callback),
  onVirtualCamStats: (callback: (stats: MediaPipelineStats) => void) =>
    on<[MediaPipelineStats]>('virtual-cam-stats', callback),
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);

export type ElectronAPI = typeof electronAPI;
