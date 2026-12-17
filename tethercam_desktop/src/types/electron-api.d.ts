export {};

declare global {
  interface DeviceInfo {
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

  interface ServerInfo {
    port: number;
    addresses: string[];
    usableAddresses: string[];
    primaryAddress: string;
    pairingToken: string;
    hostname: string;
    protocolVersion: number;
    platform: string;
    appVersion: string;
    iceServers?: IceServerEntry[];
  }

  interface IceServerEntry {
    urls: string[];
    username?: string;
    credential?: string;
  }

  interface AppInfo {
    version: string;
    name: string;
    protocolVersion: number;
    logPath: string | null;
    userData: string;
  }

  interface UsbDevice {
    id: string;
    model?: string;
    manufacturer?: string;
    status?: string;
    authorized?: boolean;
    state?: 'device' | 'unauthorized' | 'offline' | 'bootloader' | 'recovery' | 'unknown';
  }

  interface StreamStats {
    deviceId?: string;
    fps?: number;
    latencyMs?: number;
    jitterMs?: number;
    bitrate?: number;
    packetLoss?: number;
    resolution?: string;
    codec?: string;
    framesDropped?: number;
  }

  interface IceCandidatePayload {
    candidate: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
    usernameFragment?: string | null;
  }

  interface SdpOfferEvent {
    deviceId?: string;
    clientIp?: string;
    sdp: string;
  }

  interface IceCandidateEvent {
    deviceId?: string;
    clientIp?: string;
    candidate: IceCandidatePayload;
  }

  interface DiscoveredPhone {
    name: string;
    ip: string;
    port: number;
    lastSeen: number;
    role: 'mobile' | 'desktop' | 'unknown';
    invitePort: number;
    bluetoothAddress?: string;
    source?: 'mdns' | 'subnet' | 'manual';
  }

  interface InviteResult {
    ok: boolean;
    error?: string;
    invitePort?: number;
  }

  interface PhoneProbeResult {
    reachable: boolean;
    name?: string;
    model?: string;
    invitePort?: number;
  }

  interface MediaPipelineStats {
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

  interface ElectronAPI {
    getDevices: () => Promise<DeviceInfo[]>;
    getServerInfo: () => Promise<ServerInfo>;
    getIceServers: () => Promise<IceServerEntry[]>;
    getAppInfo: () => Promise<AppInfo>;
    getConnectionUrl: () => Promise<string>;
    getAllAddresses: () => Promise<string[]>;
    getUsableAddresses: () => Promise<string[]>;
    disconnectDevice: (deviceId: string) => Promise<boolean>;
    getUsbDevices: () => Promise<UsbDevice[]>;
    isAdbAvailable: () => Promise<boolean>;
    enableUsbForwarding: (deviceId: string) => Promise<boolean>;
    disableUsbForwarding: (deviceId: string) => Promise<boolean>;
    launchPhoneApp: (deviceId: string) => Promise<boolean>;
    getDiagnosticLogs: () => Promise<string[]>;
    getLogPath: () => Promise<string | null>;
    getPairingToken: () => Promise<string>;
    rotatePairingToken: () => Promise<string>;
    startVirtualCamera: (deviceId: string, offer: string) => Promise<string>;
    stopVirtualCamera: () => Promise<boolean>;
    getMediaPipelineStats: () => Promise<MediaPipelineStats | null>;
    startRecording: (deviceId: string, outputPath?: string) => Promise<string | null>;
    stopRecording: () => Promise<string | null>;
    captureSnapshot: (deviceId: string) => Promise<boolean>;
    saveSnapshot: (dataUrl: string, suggestedName?: string) => Promise<string>;
    saveRecording: (data: ArrayBuffer, suggestedName?: string) => Promise<string>;
    showItemInFolder: (filePath: string) => Promise<void>;
    getPendingOffer: (deviceId: string) => Promise<{ sdp: string; clientIp: string } | null>;
    clearPendingOffer: (deviceId: string) => Promise<void>;
    getDiscoveredDevices: () => Promise<DiscoveredPhone[]>;
    scanForDevices: (options?: { subnet?: boolean }) => Promise<DiscoveredPhone[]>;
    invitePhone: (phoneIp: string) => Promise<InviteResult>;
    probePhone: (phoneIp: string) => Promise<boolean>;
    probePhoneDetails: (phoneIp: string) => Promise<PhoneProbeResult>;
    openProjector: (deviceId: string) => Promise<void>;
    closeProjector: () => Promise<void>;
    toggleProjectorAlwaysOnTop: () => Promise<boolean>;
    resizeProjector: (width: number, height: number) => Promise<void>;
    snapProjector: (position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right') => Promise<void>;
    minimizeProjector: () => Promise<void>;
    sendCommand: (deviceId: string, command: string, payload?: unknown) => Promise<boolean>;
    broadcastCommand: (command: string, payload?: unknown) => Promise<number>;
    onDeviceConnected: (callback: (device: DeviceInfo) => void) => () => void;
    onDeviceDiscovered: (callback: (device: DiscoveredPhone) => void) => () => void;
    onDeviceLost: (callback: (id: string) => void) => () => void;
    onDeviceDisconnected: (callback: (deviceId: string) => void) => () => void;
    onDeviceUpdated: (callback: (device: DeviceInfo) => void) => () => void;
    onStreamStats: (callback: (stats: StreamStats) => void) => () => void;
    onSdpOffer: (callback: (data: SdpOfferEvent) => void) => () => void;
    onIceCandidate: (callback: (data: IceCandidateEvent) => void) => () => void;
    onDiagnosticLog: (callback: (line: string) => void) => () => void;
    onCaptureSnapshotRequest: (callback: (deviceId: string) => void) => () => void;
    onVirtualCamStatus: (callback: (stats: MediaPipelineStats) => void) => () => void;
    onVirtualCamStats: (callback: (stats: MediaPipelineStats) => void) => () => void;
  }

  interface Window {
    electronAPI: ElectronAPI;
  }
}
