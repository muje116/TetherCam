import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import StreamReceiver from './components/StreamReceiver';
import Logo from './components/Logo';
import './App.css';

interface PendingPhone {
  id: string;
  name: string;
  ip: string;
  port: number;
  invitePort: number;
  role: 'mobile' | 'desktop' | 'unknown';
  bluetoothAddress?: string;
  status: 'discovered' | 'inviting' | 'waiting';
}

interface StreamStats {
  fps?: number;
  jitterMs?: number;
  bitrate?: number;
  packetLoss?: number;
}

type IconName =
  | 'arrow-left'
  | 'arrow-right'
  | 'battery'
  | 'camera'
  | 'chevron'
  | 'clock'
  | 'expand'
  | 'external'
  | 'eye'
  | 'flash'
  | 'grid'
  | 'info'
  | 'list'
  | 'mic'
  | 'monitor'
  | 'more'
  | 'phone'
  | 'plus'
  | 'radio'
  | 'refresh'
  | 'scan'
  | 'server'
  | 'signal'
  | 'thermometer'
  | 'usb'
  | 'wifi'
  | 'x';

interface IconProps {
  name: IconName;
  size?: number;
  strokeWidth?: number;
}

const Icon: React.FC<IconProps> = ({ name, size = 16, strokeWidth = 1.8 }) => {
  const iconProps = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };

  let content: React.ReactNode;
  switch (name) {
    case 'arrow-left':
      content = <><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></>;
      break;
    case 'arrow-right':
      content = <><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></>;
      break;
    case 'battery':
      content = <><rect x="3" y="7" width="16" height="10" rx="2" /><path d="M21 10v4" /><path d="M6 10v4" /></>;
      break;
    case 'camera':
      content = <><path d="M4 7h3l1.5-2h7L17 7h3v11H4Z" /><circle cx="12" cy="12.5" r="3" /></>;
      break;
    case 'chevron':
      content = <path d="m7 10 5 5 5-5" />;
      break;
    case 'clock':
      content = <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>;
      break;
    case 'expand':
      content = <><path d="M8 3H3v5" /><path d="M3 3l6 6" /><path d="M16 3h5v5" /><path d="m21 3-6 6" /><path d="M8 21H3v-5" /><path d="m3 21 6-6" /><path d="M16 21h5v-5" /><path d="m21 21-6-6" /></>;
      break;
    case 'external':
      content = <><path d="M14 4h6v6" /><path d="m20 4-9 9" /><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" /></>;
      break;
    case 'eye':
      content = <><path d="M2.5 12s3.5-5 9.5-5 9.5 5 9.5 5-3.5 5-9.5 5-9.5-5-9.5-5Z" /><circle cx="12" cy="12" r="2.25" /></>;
      break;
    case 'flash':
      content = <path d="m13 2-9 12h7l-1 8 9-12h-7l1-8Z" />;
      break;
    case 'grid':
      content = <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>;
      break;
    case 'info':
      content = <><circle cx="12" cy="12" r="9" /><path d="M12 10v6" /><path d="M12 7.25h.01" /></>;
      break;
    case 'list':
      content = <><path d="M8 6h12" /><path d="M8 12h12" /><path d="M8 18h12" /><path d="M4 6h.01" /><path d="M4 12h.01" /><path d="M4 18h.01" /></>;
      break;
    case 'mic':
      content = <><rect x="8" y="3" width="8" height="12" rx="4" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /><path d="M8 21h8" /></>;
      break;
    case 'monitor':
      content = <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8" /><path d="M12 17v4" /></>;
      break;
    case 'more':
      content = <><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" /></>;
      break;
    case 'phone':
      content = <><rect x="6" y="2.5" width="12" height="19" rx="2.2" /><path d="M10 5h4" /><path d="M11 18.5h2" /></>;
      break;
    case 'plus':
      content = <><path d="M12 5v14" /><path d="M5 12h14" /></>;
      break;
    case 'radio':
      content = <><circle cx="12" cy="12" r="3" /><path d="M5.6 5.6a9 9 0 0 0 0 12.8" /><path d="M18.4 5.6a9 9 0 0 1 0 12.8" /><path d="M2.8 2.8a13 13 0 0 0 0 18.4" /><path d="M21.2 2.8a13 13 0 0 1 0 18.4" /></>;
      break;
    case 'refresh':
      content = <><path d="M20 11a8 8 0 0 0-14-4L4 9" /><path d="M4 4v5h5" /><path d="M4 13a8 8 0 0 0 14 4l2-2" /><path d="M20 20v-5h-5" /></>;
      break;
    case 'scan':
      content = <><path d="M4 8V5a1 1 0 0 1 1-1h3" /><path d="M16 4h3a1 1 0 0 1 1 1v3" /><path d="M20 16v3a1 1 0 0 1-1 1h-3" /><path d="M8 20H5a1 1 0 0 1-1-1v-3" /><path d="M8 12h8" /><path d="M12 8v8" /></>;
      break;
    case 'server':
      content = <><rect x="3" y="4" width="18" height="6" rx="1.5" /><rect x="3" y="14" width="18" height="6" rx="1.5" /><path d="M7 7h.01" /><path d="M7 17h.01" /><path d="M11 7h7" /><path d="M11 17h7" /></>;
      break;
    case 'signal':
      content = <><path d="M4 20h2" /><path d="M8 16h2" /><path d="M12 12h2" /><path d="M16 8h2" /><path d="M20 4h.01" /></>;
      break;
    case 'thermometer':
      content = <><path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0Z" /><path d="M12 11v6" /></>;
      break;
    case 'usb':
      content = <><path d="M12 3v13" /><path d="m8 7 4-4 4 4" /><path d="M12 16H7a2 2 0 0 1-2-2v-1" /><path d="m5 10-2 3 2 3" /><path d="M12 16h5a2 2 0 0 0 2-2v-1" /><circle cx="19" cy="10" r="1.2" /><path d="M12 16v4" /><path d="m10 20 2 2 2-2" /></>;
      break;
    case 'wifi':
      content = <><path d="M3 8.5a14 14 0 0 1 18 0" /><path d="M6 12a9.5 9.5 0 0 1 12 0" /><path d="M9 15.5a5 5 0 0 1 6 0" /><path d="M12 19h.01" /></>;
      break;
    case 'x':
      content = <><path d="m6 6 12 12" /><path d="m18 6-12 12" /></>;
      break;
    default:
      content = null;
  }

  return <svg {...iconProps}>{content}</svg>;
};

const ProjectorView: React.FC<{ deviceId: string }> = ({ deviceId }) => {
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState(true);

  return (
    <div className="projector-stage">
      <StreamReceiver deviceId={deviceId} muted={false} />
      <div className="projector-overlay-container">
        <div className="projector-drag-handle" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
          ⋮⋮ TetherCam Projector
        </div>
        <div className="projector-controls">
          <button className={`btn-control-icon ${isAlwaysOnTop ? 'active' : ''}`} title="Always on Top"
            onClick={async () => { const active = await window.electronAPI.toggleProjectorAlwaysOnTop(); setIsAlwaysOnTop(active); }}>
            📌
          </button>
          <div className="snap-group">
            <button className="btn-control-mini" onClick={() => window.electronAPI.snapProjector('top-left')}>↖</button>
            <button className="btn-control-mini" onClick={() => window.electronAPI.snapProjector('top-right')}>↗</button>
            <button className="btn-control-mini" onClick={() => window.electronAPI.snapProjector('bottom-left')}>↙</button>
            <button className="btn-control-mini" onClick={() => window.electronAPI.snapProjector('bottom-right')}>↘</button>
          </div>
          <button className="btn-control-close" onClick={() => window.electronAPI.closeProjector()}>✕</button>
        </div>
      </div>
    </div>
  );
};

type TransitionType = 'cut' | 'fade' | 'slide' | 'wipe';

const transitionOptions: { value: TransitionType; label: string; symbol: string }[] = [
  { value: 'cut', label: 'Cut', symbol: '↯' },
  { value: 'fade', label: 'Fade', symbol: '◒' },
  { value: 'slide', label: 'Slide', symbol: '→' },
  { value: 'wipe', label: 'Wipe', symbol: '◧' },
];

const platformLabel = (platform: DeviceInfo['platform']): string => platform === 'ios' ? 'iOS' : 'Android';

const connectionLabel = (connectionType: DeviceInfo['connectionType']): string => {
  switch (connectionType) {
    case 'wifi': return 'Wi-Fi';
    case 'usb': return 'USB';
    case 'hotspot': return 'Hotspot';
    case 'bluetooth': return 'Bluetooth';
    default: return connectionType;
  }
};

const statusTone = (status: DeviceInfo['status']): 'online' | 'warning' | 'offline' => {
  if (status === 'connected') return 'online';
  if (status === 'buffering' || status === 'connecting') return 'warning';
  return 'offline';
};

const statusLabel = (status: DeviceInfo['status']): string => {
  if (status === 'connected') return 'CONNECTED';
  if (status === 'buffering') return 'BUFFERING';
  if (status === 'connecting') return 'CONNECTING';
  return 'OFFLINE';
};

const formatFps = (fps?: number): string => {
  if (fps == null || !Number.isFinite(fps)) return '—';
  return Number.isInteger(fps) ? String(fps) : fps.toFixed(1);
};

const formatBitrate = (bitrate?: number): string => {
  if (bitrate == null || !Number.isFinite(bitrate) || bitrate <= 0) return '—';
  if (bitrate >= 1000) return `${(bitrate / 1000).toFixed(bitrate >= 10000 ? 0 : 1)} Mbps`;
  return `${Math.round(bitrate)} kbps`;
};

const Metric: React.FC<{ icon: IconName; label: string; value: string; tone?: 'green' | 'teal' | 'orange' }> = ({ icon, label, value, tone = 'teal' }) => (
  <div className="metric">
    <span className={`metric-icon metric-icon--${tone}`}><Icon name={icon} size={14} /></span>
    <span className="metric-copy">
      <span className="metric-label">{label}</span>
      <strong>{value}</strong>
    </span>
  </div>
);

const StreamStatsLine: React.FC<{ device?: DeviceInfo; stats?: StreamStats; prominent?: boolean }> = ({ device, stats, prominent = false }) => {
  const fps = stats?.fps ?? device?.streamSettings?.fps;
  const bitrate = stats?.bitrate ?? device?.streamSettings?.bitrate;
  const jitter = stats?.jitterMs;
  const packetLoss = stats?.packetLoss;

  return (
    <div className={`stream-health ${prominent ? 'stream-health--prominent' : ''}`}>
      <span><Icon name="signal" size={13} /> {formatFps(fps)} FPS</span>
      <span><Icon name="clock" size={13} /> {jitter != null ? `${jitter} ms` : '— ms'}</span>
      <span>{formatBitrate(bitrate)}</span>
      <span>Loss: {packetLoss != null ? `${packetLoss}%` : '—'}</span>
    </div>
  );
};

interface CameraControlsProps {
  deviceId: string;
  showProjector?: boolean;
  showDisconnect?: boolean;
  onCommand: (deviceId: string, command: string) => void;
  onFullscreen: (elementId: string) => void;
  onProjector: (deviceId: string) => void;
  onDisconnect: (deviceId: string) => void;
  fullscreenTarget: string;
}

const CameraControls: React.FC<CameraControlsProps> = ({
  deviceId,
  showProjector = false,
  showDisconnect = false,
  onCommand,
  onFullscreen,
  onProjector,
  onDisconnect,
  fullscreenTarget,
}) => (
  <div className="camera-controls" aria-label="Camera controls">
    <button type="button" className="control-button" title="Toggle camera" aria-label="Toggle camera" onClick={() => onCommand(deviceId, 'toggle-camera-state')}>
      <Icon name="camera" />
    </button>
    <button type="button" className="control-button" title="Toggle microphone" aria-label="Toggle microphone" onClick={() => onCommand(deviceId, 'toggle-mic-state')}>
      <Icon name="mic" />
    </button>
    <button type="button" className="control-button" title="Flip camera" aria-label="Flip camera" onClick={() => onCommand(deviceId, 'toggle-camera')}>
      <span className="control-glyph">↔</span>
    </button>
    <button type="button" className="control-button" title="Toggle torch" aria-label="Toggle torch" onClick={() => onCommand(deviceId, 'toggle-torch')}>
      <Icon name="flash" />
    </button>
    {showProjector && (
      <button type="button" className="control-button" title="Open borderless projector" aria-label="Open borderless projector" onClick={() => onProjector(deviceId)}>
        <Icon name="external" />
      </button>
    )}
    <button type="button" className="control-button" title="Fullscreen" aria-label="Fullscreen" onClick={() => onFullscreen(fullscreenTarget)}>
      <Icon name="expand" />
    </button>
    {showDisconnect && (
      <button type="button" className="control-button control-button--danger" title="Disconnect device" aria-label="Disconnect device" onClick={() => onDisconnect(deviceId)}>
        <Icon name="x" />
      </button>
    )}
  </div>
);

interface ProductionPanelProps {
  variant: 'preview' | 'live';
  device?: DeviceInfo;
  stats?: StreamStats;
  isVirtualCamActive?: boolean;
  isRecording?: boolean;
  onStatsUpdate: (deviceId: string, stats: StreamStats) => void;
  onCommand: (deviceId: string, command: string) => void;
  onFullscreen: (elementId: string) => void;
  onProjector: (deviceId: string) => void;
  onDisconnect: (deviceId: string) => void;
  onRecordingSaved?: (filePath: string) => void;
  onRecordingError?: (message: string) => void;
}

const EmptyCameraState: React.FC<{ variant: 'preview' | 'live'; compact?: boolean }> = ({ variant, compact = false }) => (
  <div className={`empty-camera-state ${compact ? 'empty-camera-state--compact' : ''}`}>
    <Logo size={compact ? 32 : 48} />
    <strong>{variant === 'preview' ? 'Select a camera for preview' : 'No live source selected'}</strong>
    <span>{variant === 'preview' ? 'Choose a phone from Connected Devices below' : 'Apply a transition to put a source on air'}</span>
  </div>
);

const ProductionPanel: React.FC<ProductionPanelProps> = ({
  variant,
  device,
  stats,
  isVirtualCamActive = false,
  isRecording = false,
  onStatsUpdate,
  onCommand,
  onFullscreen,
  onProjector,
  onDisconnect,
  onRecordingSaved,
  onRecordingError,
}) => {
  const isLivePanel = variant === 'live';
  const panelId = `${variant}-source-panel`;

  return (
    <section className={`production-panel production-panel--${variant}`} id={panelId}>
      <div className="panel-header">
        <div className="panel-heading">
          <span className="panel-heading-icon"><Icon name={isLivePanel ? 'radio' : 'eye'} size={15} /></span>
          <div>
            <div className="panel-kicker">{isLivePanel ? 'LIVE (CURRENT)' : 'PREVIEW (NEXT)'}</div>
            <div className="panel-subtitle">{device ? `${platformLabel(device.platform)} source` : 'Awaiting source'}</div>
          </div>
        </div>
        {isLivePanel && device ? (
          <StreamStatsLine device={device} stats={stats} prominent />
        ) : (
          <span className={`panel-state panel-state--${device ? statusTone(device.status) : 'offline'}`}>
            <span className="status-dot" /> {device ? statusLabel(device.status) : 'NO SOURCE'}
          </span>
        )}
      </div>

      <div className="panel-viewport">
        {device ? (
          <>
            <StreamReceiver
              deviceId={device.id}
              isVirtualCamActive={isLivePanel && isVirtualCamActive}
              isRecording={isLivePanel && isRecording}
              muted
              onStatsUpdate={(nextStats) => onStatsUpdate(device.id, nextStats)}
              onRecordingSaved={onRecordingSaved}
              onRecordingError={onRecordingError}
            />
            <div className={`viewport-badge viewport-badge--${isLivePanel ? 'live' : 'preview'}`}>
              <span className="status-dot" /> {isLivePanel ? 'ON AIR' : 'NEXT'}
            </div>
          </>
        ) : (
          <EmptyCameraState variant={variant} />
        )}
      </div>

      {device ? (
        <div className="panel-footer">
          <div className="panel-source-info">
            <div className="source-name-row">
              <span className={`status-dot status-dot--${statusTone(device.status)}`} />
              <strong className="source-name" title={device.name}>{device.name || 'Phone'}</strong>
              {isLivePanel && <span className="live-badge">LIVE</span>}
            </div>
            <div className="source-subline">{device.model || 'Mobile camera'} <span>•</span> {platformLabel(device.platform)} <span>•</span> {connectionLabel(device.connectionType)}</div>
            <div className="source-address"><Icon name="wifi" size={12} /> {device.ip}</div>
          </div>
          <div className="panel-metrics">
            <Metric icon="battery" label="Battery" value={`${device.battery ?? 0}%`} tone="green" />
            <Metric icon="thermometer" label="Temp" value={`${device.temperature ?? '—'}°C`} tone="orange" />
            <Metric icon="monitor" label="Format" value={device.streamSettings?.resolution ?? '—'} />
            <Metric icon="signal" label="Frame rate" value={`${formatFps(stats?.fps ?? device.streamSettings?.fps)} FPS`} />
          </div>
          <CameraControls
            deviceId={device.id}
            showProjector={isLivePanel}
            showDisconnect={isLivePanel}
            onCommand={onCommand}
            onFullscreen={onFullscreen}
            onProjector={onProjector}
            onDisconnect={onDisconnect}
            fullscreenTarget={panelId}
          />
        </div>
      ) : (
        <div className="panel-empty-footer">Connect a phone or choose a connected source to populate this panel.</div>
      )}
    </section>
  );
};

interface TransitionPanelProps {
  previewDevice?: DeviceInfo;
  liveDevice?: DeviceInfo;
  transitionType: TransitionType;
  duration: string;
  onTransitionTypeChange: (value: TransitionType) => void;
  onDurationChange: (value: string) => void;
  onApply: () => void;
  onToPreview: () => void;
  statusMessage?: string;
}

const TransitionPanel: React.FC<TransitionPanelProps> = ({
  previewDevice,
  liveDevice,
  transitionType,
  duration,
  onTransitionTypeChange,
  onDurationChange,
  onApply,
  onToPreview,
  statusMessage,
}) => (
  <section className="transition-panel">
    <div className="transition-header">
      <div>
        <div className="panel-kicker">TRANSITIONS</div>
        <div className="panel-subtitle">Route the next source to program</div>
      </div>
      <Icon name="arrow-right" size={17} />
    </div>

    <div className="transition-route" aria-label="Transition route">
      <div className="route-source route-source--next">
        <span className="route-label">NEXT</span>
        <strong title={previewDevice?.name}>{previewDevice?.name ?? 'No source'}</strong>
      </div>
      <span className="route-line"><span /></span>
      <div className="route-source route-source--live">
        <span className="route-label">LIVE</span>
        <strong title={liveDevice?.name}>{liveDevice?.name ?? 'No source'}</strong>
      </div>
    </div>

    <div className="transition-options">
      {transitionOptions.map((option) => (
        <button
          type="button"
          key={option.value}
          className={`transition-option ${transitionType === option.value ? 'is-active' : ''}`}
          onClick={() => onTransitionTypeChange(option.value)}
          aria-pressed={transitionType === option.value}
        >
          <span className="transition-symbol">{option.symbol}</span>
          <span>{option.label}</span>
        </button>
      ))}
    </div>

    <label className="field-label" htmlFor="transition-duration">DURATION</label>
    <div className="select-wrap">
      <Icon name="clock" size={14} />
      <select id="transition-duration" value={duration} onChange={(event) => onDurationChange(event.target.value)}>
        <option value="300">300 ms</option>
        <option value="500">500 ms</option>
        <option value="750">750 ms</option>
        <option value="1000">1 s</option>
      </select>
      <Icon name="chevron" size={14} />
    </div>

    <button type="button" className="take-live-button" onClick={onApply} disabled={!previewDevice}>
      <Icon name="arrow-right" size={16} />
      <span>Apply Transition</span>
    </button>

    <button type="button" className="route-button" onClick={onApply} disabled={!previewDevice}>
      <span className="route-button-icon"><Icon name="arrow-right" size={15} /></span>
      <span>To Live</span>
    </button>
    <button type="button" className="route-button route-button--secondary" onClick={onToPreview} disabled={!liveDevice}>
      <span className="route-button-icon"><Icon name="arrow-left" size={15} /></span>
      <span>To Preview</span>
    </button>

    <div className="transition-note">
      <Icon name="info" size={12} />
      <span>Source promotion is live now; visual timing is reserved for the transition service.</span>
    </div>

    <div className="transition-status" aria-live="polite">
      <span className="status-dot status-dot--online" />
      <span>{statusMessage || (previewDevice ? 'Ready to take source live' : 'Connect a phone to begin')}</span>
    </div>
  </section>
);

interface DeviceCardProps {
  device: DeviceInfo;
  selected: boolean;
  live: boolean;
  stats?: StreamStats;
  onSelect: (deviceId: string) => void;
  onCommand: (deviceId: string, command: string) => void;
  onProjector: (deviceId: string) => void;
  onDisconnect: (deviceId: string) => void;
}

const DeviceCard: React.FC<DeviceCardProps> = ({ device, selected, live, stats, onSelect, onCommand, onProjector, onDisconnect }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const cardFps = stats?.fps ?? device.streamSettings?.fps;

  return (
    <article
      className={`device-card ${selected ? 'is-selected' : ''} ${live ? 'is-live' : ''}`}
      onClick={() => onSelect(device.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(device.id);
        }
      }}
      role="button"
      tabIndex={0}
    >
      <div className="device-card-preview">
        <StreamReceiver deviceId={device.id} muted enableSnapshots={false} />
        <div className="device-card-preview__shade" />
        <div className="device-card-preview__topline">
          <span className={`connection-chip connection-chip--${statusTone(device.status)}`}><span className="status-dot" /> {statusLabel(device.status)}</span>
          {live && <span className="live-badge">LIVE</span>}
          {!live && selected && <span className="next-badge">NEXT</span>}
        </div>
        <div className="device-card-preview__label"><Icon name="phone" size={13} /> {device.model || platformLabel(device.platform)}</div>
      </div>

      <div className="device-card-body">
        <div className="device-card-heading">
          <div className="device-card-name-wrap">
            <span className={`status-dot status-dot--${statusTone(device.status)}`} />
            <strong title={device.name}>{device.name || 'Phone'}</strong>
          </div>
          <button
            type="button"
            className="card-more-button"
            aria-label={`More options for ${device.name}`}
            aria-expanded={menuOpen}
            onClick={(event) => { event.stopPropagation(); setMenuOpen((open) => !open); }}
          >
            <Icon name="more" size={17} />
          </button>
          {menuOpen && (
            <div className="device-card-menu" onClick={(event) => event.stopPropagation()}>
              <button type="button" onClick={() => { onSelect(device.id); setMenuOpen(false); }}>Set as preview</button>
              <button type="button" onClick={() => { onProjector(device.id); setMenuOpen(false); }}>Open projector</button>
              <button type="button" className="is-danger" onClick={() => { onDisconnect(device.id); setMenuOpen(false); }}>Disconnect</button>
            </div>
          )}
        </div>
        <div className="device-card-subline">{platformLabel(device.platform)} <span>•</span> {connectionLabel(device.connectionType)} <span>•</span> {device.ip}</div>

        <div className="device-card-health">
          <span><Icon name="battery" size={13} /> {device.battery ?? 0}%</span>
          <span><Icon name="thermometer" size={13} /> {device.temperature ?? '—'}°C</span>
          <span><Icon name="signal" size={13} /> {formatFps(cardFps)} FPS</span>
        </div>

        <div className="device-card-specs">
          <span><small>Resolution</small><strong>{device.streamSettings?.resolution ?? '—'}</strong></span>
          <span><small>Bitrate</small><strong>{formatBitrate(stats?.bitrate ?? device.streamSettings?.bitrate)}</strong></span>
        </div>

        <div className="device-card-actions">
          <button type="button" className="card-action" title="Toggle camera" aria-label="Toggle camera" onClick={(event) => { event.stopPropagation(); onCommand(device.id, 'toggle-camera-state'); }}>
            <Icon name="camera" size={14} />
          </button>
          <button type="button" className="card-action" title="Toggle microphone" aria-label="Toggle microphone" onClick={(event) => { event.stopPropagation(); onCommand(device.id, 'toggle-mic-state'); }}>
            <Icon name="mic" size={14} />
          </button>
          <button type="button" className={`card-action ${selected ? 'is-active' : ''}`} title="Set as preview" aria-label="Set as preview" aria-pressed={selected} onClick={(event) => { event.stopPropagation(); onSelect(device.id); }}>
            <Icon name="monitor" size={14} />
          </button>
          <button type="button" className="card-action" title="Open projector" aria-label="Open projector" onClick={(event) => { event.stopPropagation(); onProjector(device.id); }}>
            <Icon name="external" size={14} />
          </button>
          <button type="button" className="card-action" title="More options" aria-label="More options" onClick={(event) => { event.stopPropagation(); setMenuOpen((open) => !open); }}>
            <Icon name="more" size={14} />
          </button>
        </div>
      </div>
    </article>
  );
};

const AddDeviceCard: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" className="add-device-card" onClick={onClick}>
    <span className="add-device-icon"><Icon name="plus" size={25} /></span>
    <strong>Add Device</strong>
    <span>Invite another phone to connect</span>
  </button>
);

const MainView: React.FC = () => {
  const [qrCodeUrl, setQrCodeUrl] = useState<string>('');
  const [connectionUrl, setConnectionUrl] = useState<string>('');
  const [discoveredPhones, setDiscoveredPhones] = useState<PendingPhone[]>([]);
  const [phoneIpInput, setPhoneIpInput] = useState('');
  const [inviteStatus, setInviteStatus] = useState<string>('');
  const [usbDevices, setUsbDevices] = useState<{ id: string; model?: string; status?: string; state?: string }[]>([]);
  const [connectedDevices, setConnectedDevices] = useState<DeviceInfo[]>([]);
  const [serverInfo, setServerInfo] = useState<{ port: number; addresses: string[] } | null>(null);
  const [allAddresses, setAllAddresses] = useState<string[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [liveDeviceId, setLiveDeviceId] = useState<string | null>(null);
  const [usbStatus, setUsbStatus] = useState<string>('USB not scanned');
  const [searchStatus, setSearchStatus] = useState<string>('');
  const [diagnosticLogs, setDiagnosticLogs] = useState<string[]>([]);
  const [streamStats, setStreamStats] = useState<Record<string, StreamStats>>({});
  const [isVirtualCamActive, setIsVirtualCamActive] = useState<boolean>(false);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [controlStatus, setControlStatus] = useState<string>('');
  const [transitionType, setTransitionType] = useState<TransitionType>('cut');
  const [transitionDuration, setTransitionDuration] = useState('300');
  const [deviceFilter, setDeviceFilter] = useState<'all' | 'android' | 'ios'>('all');
  const [deviceView, setDeviceView] = useState<'grid' | 'list'>('grid');
  const [pairingToken, setPairingToken] = useState<string>('');
  const [tokenVisible, setTokenVisible] = useState<boolean>(false);
  const [logPath, setLogPath] = useState<string | null>(null);
  const [recordingSavedPath, setRecordingSavedPath] = useState<string | null>(null);
  const [virtualCamStats, setVirtualCamStats] = useState<MediaPipelineStats | null>(null);
  const phoneIpRef = useRef<HTMLInputElement>(null);

  const previewDeviceId = selectedDeviceId && connectedDevices.some((device) => device.id === selectedDeviceId)
    ? selectedDeviceId
    : (connectedDevices[0]?.id ?? null);
  const programDeviceId = liveDeviceId && connectedDevices.some((device) => device.id === liveDeviceId)
    ? liveDeviceId
    : (connectedDevices[0]?.id ?? null);
  const selectedDevice = connectedDevices.find((device) => device.id === previewDeviceId);
  const liveDevice = connectedDevices.find((device) => device.id === programDeviceId);
  const outputDeviceId = programDeviceId ?? previewDeviceId;
  const outputDevice = connectedDevices.find((device) => device.id === outputDeviceId);
  const selectedStats = previewDeviceId ? streamStats[previewDeviceId] : undefined;
  const liveStats = programDeviceId ? streamStats[programDeviceId] : undefined;

  const refreshPairingInfo = useCallback(async () => {
    try {
      const info = await window.electronAPI.getServerInfo();
      setServerInfo(info);
      setPairingToken(info.pairingToken ?? '');
      const url = await window.electronAPI.getConnectionUrl();
      setConnectionUrl(url);
      const qrTarget = info.pairingToken
        ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(info.pairingToken)}`
        : url;
      const qrData = await QRCode.toDataURL(qrTarget);
      setQrCodeUrl(qrData);
    } catch (error) {
      console.error('Failed to refresh pairing info', error);
    }
  }, []);

  const rotatePairingToken = useCallback(async () => {
    try {
      const token = await window.electronAPI.rotatePairingToken();
      setPairingToken(token);
      setTokenVisible(true);
      await refreshPairingInfo();
      setControlStatus('Pairing token rotated — reconnect phones with the new QR');
    } catch (error) {
      setControlStatus(`Token rotation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [refreshPairingInfo]);

  const toggleRecording = useCallback(async () => {
    if (!outputDeviceId) return;
    if (isRecording) {
      setIsRecording(false);
      setControlStatus('Finishing recording…');
      return;
    }
    setIsRecording(true);
    setRecordingSavedPath(null);
    setControlStatus('Recording started');
  }, [isRecording, outputDeviceId]);

  const toggleVirtualCam = useCallback(async () => {
    if (!outputDeviceId) return;
    try {
      if (isVirtualCamActive) {
        const stopped = await window.electronAPI.stopVirtualCamera();
        setIsVirtualCamActive(false);
        setControlStatus(stopped ? 'Virtual camera stopped' : 'Virtual camera was not running');
      } else {
        setIsVirtualCamActive(true);
        setControlStatus('Virtual camera starting…');
      }
    } catch (error) {
      setControlStatus(`Virtual camera error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [outputDeviceId, isVirtualCamActive]);

  useEffect(() => {
    if (!isVirtualCamActive) return;
    return () => { void window.electronAPI.stopVirtualCamera(); };
  }, [isVirtualCamActive, outputDeviceId]);

  const launchAppOnPhone = useCallback(async (deviceId: string) => {
    const ok = await window.electronAPI.launchPhoneApp(deviceId);
    if (ok) {
      setUsbStatus('App launched on device — waiting for it to connect...');
    } else {
      setUsbStatus('Could not launch app — open TetherCam manually on the phone');
    }
    return ok;
  }, []);

  const disconnectDevice = useCallback(async (deviceId: string) => {
    const device = connectedDevices.find((item) => item.id === deviceId);
    await window.electronAPI.disconnectDevice(deviceId);
    // A USB-connected phone had adb reverse/forward rules set up; tear them
    // down so the next session or another tool does not inherit them.
    if (device?.connectionType === 'usb') {
      for (const dev of usbDevices) {
        if (dev.status === 'device') {
          await window.electronAPI.disableUsbForwarding(dev.id).catch(() => false);
        }
      }
    }
  }, [connectedDevices, usbDevices]);

  const scanUsbAndForward = useCallback(async () => {
    const devices = await window.electronAPI.getUsbDevices();
    setUsbDevices(devices);
    if (devices.length === 0) {
      setUsbStatus('No USB phone detected');
      return;
    }
    const unauthorized = devices.filter((dev) => dev.state === 'unauthorized' || dev.status === 'unauthorized');
    const ready = devices.filter((dev) => dev.status === 'device');
    if (ready.length === 0) {
      setUsbStatus(
        unauthorized.length > 0
          ? 'Phone is connected but USB debugging is unauthorized — accept the prompt on the phone'
          : `USB device found but not ready (${devices[0]?.state ?? devices[0]?.status ?? 'unknown'})`,
      );
      return;
    }
    let forwarded = 0;
    for (const dev of ready) {
      if (await window.electronAPI.enableUsbForwarding(dev.id)) {
        forwarded += 1;
      }
    }
    setUsbStatus(`USB forwarded: ${forwarded}/${ready.length} — launching app...`);
    for (const dev of ready) {
      await launchAppOnPhone(dev.id);
    }
  }, [launchAppOnPhone]);

  const scanNetworkPhones = useCallback(async () => {
    setSearchStatus('Scanning network...');
    const found = await window.electronAPI.scanForDevices();
    setDiscoveredPhones((prev) => {
      const merged = new Map(prev.map((phone) => [phone.id, phone]));
      for (const phone of found) {
        const id = `${phone.ip}:${phone.invitePort}`;
        merged.set(id, {
          id,
          name: phone.name,
          ip: phone.ip,
          port: phone.port,
          invitePort: phone.invitePort,
          role: phone.role,
          bluetoothAddress: phone.bluetoothAddress,
          status: merged.get(id)?.status ?? 'discovered',
        });
      }
      return Array.from(merged.values());
    });
    setSearchStatus(`Found ${found.length} phone(s) on LAN`);
  }, []);

  const invitePhone = useCallback(async (phoneIp: string, label?: string) => {
    setInviteStatus(`Inviting ${label ?? phoneIp}...`);
    const result = await window.electronAPI.invitePhone(phoneIp);
    if (result.ok) {
      setInviteStatus(`Invite sent to ${label ?? phoneIp} — waiting for connection`);
      setDiscoveredPhones((prev) => prev.map((phone) => phone.ip === phoneIp ? { ...phone, status: 'waiting' as const } : phone));
    } else {
      setInviteStatus(`Invite failed: ${result.error ?? 'phone unreachable (is the app open?)'}`);
    }
  }, []);

  const addPhoneManually = useCallback(async () => {
    const ip = phoneIpInput.trim();
    if (!ip) return;
    const reachable = await window.electronAPI.probePhone(ip);
    const id = `${ip}:4748`;
    setDiscoveredPhones((prev) => {
      if (prev.some((phone) => phone.ip === ip)) return prev;
      return [
        ...prev,
        {
          id,
          name: reachable ? 'Phone (manual)' : 'Phone (unverified)',
          ip,
          port: 4748,
          invitePort: 4748,
          role: 'mobile' as const,
          status: 'discovered' as const,
        },
      ];
    });
    await invitePhone(ip, 'manual phone');
  }, [phoneIpInput, invitePhone]);

  const searchDevices = useCallback(async () => {
    setSearchStatus('Searching...');
    const activeDevices = await window.electronAPI.getDevices();
    setConnectedDevices(activeDevices);
    setSelectedDeviceId((prev) => prev && activeDevices.some((device) => device.id === prev) ? prev : (activeDevices[0]?.id ?? null));
    setLiveDeviceId((prev) => prev && activeDevices.some((device) => device.id === prev) ? prev : (activeDevices[0]?.id ?? null));
    await scanUsbAndForward();
    await scanNetworkPhones();
    setSearchStatus(`Connected: ${activeDevices.length} · scan complete`);
  }, [scanUsbAndForward, scanNetworkPhones]);

  const handleSnapshot = useCallback(async () => {
    if (!outputDeviceId) return;
    const requested = await window.electronAPI.captureSnapshot(outputDeviceId);
    setControlStatus(requested ? 'Snapshot requested — check your Pictures folder' : 'Snapshot failed');
  }, [outputDeviceId]);


  useEffect(() => {
    if (!window.electronAPI) return;
    let cancelled = false;

    const init = async () => {
      const url = await window.electronAPI.getConnectionUrl();
      if (cancelled) return;
      setConnectionUrl(url);
      const qrData = await QRCode.toDataURL(url);
      if (cancelled) return;
      setQrCodeUrl(qrData);

      const info = await window.electronAPI.getServerInfo();
      if (cancelled) return;
      setServerInfo(info);
      setPairingToken(info.pairingToken ?? '');
      const appInfo = await window.electronAPI.getAppInfo();
      if (!cancelled) setLogPath(appInfo.logPath);
      const addrs = await window.electronAPI.getAllAddresses();
      if (cancelled) return;
      setAllAddresses(addrs);

      const activeDevices = await window.electronAPI.getDevices();
      if (cancelled) return;
      setConnectedDevices(activeDevices);
      if (activeDevices.length > 0) {
        setSelectedDeviceId((prev) => prev ?? activeDevices[0].id);
        setLiveDeviceId((prev) => prev ?? activeDevices[0].id);
      }

      await scanUsbAndForward();
      if (cancelled) return;
      await scanNetworkPhones();
      if (cancelled) return;
      const logs = await window.electronAPI.getDiagnosticLogs();
      setDiagnosticLogs(logs.slice(-30));
    };

    void init();
    return () => { cancelled = true; };
  }, [scanUsbAndForward, scanNetworkPhones]);

  useEffect(() => {
    if (!window.electronAPI) return;
    const removeDiscovered = window.electronAPI.onDeviceDiscovered((device) => {
      const id = `${device.ip}:${device.invitePort}`;
      setDiscoveredPhones((prev) => {
        if (prev.find((item) => item.id === id)) {
          return prev.map((item) => item.id === id ? { ...item, ...device, id, status: item.status } : item);
        }
        return [
          ...prev,
          {
            id,
            name: device.name,
            ip: device.ip,
            port: device.port,
            invitePort: device.invitePort,
            role: device.role,
            bluetoothAddress: device.bluetoothAddress,
            status: 'discovered' as const,
          },
        ];
      });
    });

    const removeConnected = window.electronAPI.onDeviceConnected((device: DeviceInfo) => {
      setConnectedDevices((prev) => prev.some((item) => item.id === device.id) ? prev.map((item) => item.id === device.id ? device : item) : [...prev, device]);
      setSelectedDeviceId((prev) => prev ?? device.id);
      setLiveDeviceId((prev) => prev ?? device.id);
      setDiscoveredPhones((prev) => prev.filter((phone) => phone.ip !== device.ip));
      setInviteStatus(`${device.name} connected via ${device.connectionType}`);
    });

    const removeDisconnected = window.electronAPI.onDeviceDisconnected((deviceId: string) => {
      setConnectedDevices((prev) => prev.filter((device) => device.id !== deviceId));
      setSelectedDeviceId((prev) => (prev === deviceId ? null : prev));
      setLiveDeviceId((prev) => (prev === deviceId ? null : prev));
      setStreamStats((prev) => {
        const next = { ...prev };
        delete next[deviceId];
        return next;
      });
    });

    const removeUpdated = window.electronAPI.onDeviceUpdated((device: DeviceInfo) => {
      setConnectedDevices((prev) => {
        const existing = prev.find((item) => item.id === device.id);
        return existing ? prev.map((item) => item.id === device.id ? device : item) : [...prev, device];
      });
    });

    const removeDiag = window.electronAPI.onDiagnosticLog((line: string) => {
      setDiagnosticLogs((prev) => [...prev.slice(-29), line]);
    });

    const removeVCStats = window.electronAPI.onVirtualCamStats((stats: MediaPipelineStats) => {
      setVirtualCamStats(stats);
    });
    const removeVCStatus = window.electronAPI.onVirtualCamStatus((stats: MediaPipelineStats) => {
      setVirtualCamStats(stats);
      if (stats.status === 'error' && stats.error) {
        setControlStatus(`Virtual camera error: ${stats.error}`);
      }
    });

    return () => {
      removeDiscovered();
      removeConnected();
      removeDisconnected();
      removeUpdated();
      removeDiag();
      removeVCStats();
      removeVCStatus();
    };
  }, []);

  const sendDeviceCommand = useCallback(async (deviceId: string, command: string, payload?: unknown) => {
    const ok = await window.electronAPI.sendCommand(deviceId, command, payload);
    setControlStatus(ok ? `${command} sent` : 'Device is no longer connected');
  }, []);



  const requestFullscreen = useCallback((elementId: string) => {
    const element = document.getElementById(elementId);
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void element?.requestFullscreen();
    }
  }, []);

  const handleStatsUpdate = useCallback((deviceId: string, stats: StreamStats) => {
    setStreamStats((prev) => ({ ...prev, [deviceId]: stats }));
  }, []);

  const applyTransition = useCallback(() => {
    if (!previewDeviceId) {
      setControlStatus('Select a source from Connected Devices first');
      return;
    }
    setLiveDeviceId(previewDeviceId);
    setControlStatus(`${selectedDevice?.name ?? 'Source'} is live · ${transitionType} preset staged at ${transitionDuration} ms`);
  }, [previewDeviceId, selectedDevice, transitionDuration, transitionType]);

  const moveLiveToPreview = useCallback(() => {
    if (!programDeviceId) return;
    setSelectedDeviceId(programDeviceId);
    setControlStatus(`${liveDevice?.name ?? 'Live source'} copied to preview`);
  }, [liveDevice, programDeviceId]);

  const focusAddPhone = useCallback(() => {
    document.querySelector<HTMLElement>('.sidebar')?.scrollTo({ top: 0, behavior: 'smooth' });
    setInviteStatus('Enter a phone IP or scan for nearby phones');
    window.setTimeout(() => phoneIpRef.current?.focus(), 150);
  }, []);

  const filterOptions = useMemo(() => {
    const options: { value: 'all' | 'android' | 'ios'; label: string }[] = [
      { value: 'all', label: `All Devices (${connectedDevices.length})` },
    ];
    if (connectedDevices.some((device) => device.platform === 'android')) {
      options.push({ value: 'android', label: `Android (${connectedDevices.filter((device) => device.platform === 'android').length})` });
    }
    if (connectedDevices.some((device) => device.platform === 'ios')) {
      options.push({ value: 'ios', label: `iOS (${connectedDevices.filter((device) => device.platform === 'ios').length})` });
    }
    return options;
  }, [connectedDevices]);

  const visibleDevices = useMemo(() => {
    const filtered = deviceFilter === 'all' ? connectedDevices : connectedDevices.filter((device) => device.platform === deviceFilter);
    return [...filtered].sort((left, right) => (left.name || 'Phone').localeCompare(right.name || 'Phone'));
  }, [connectedDevices, deviceFilter]);

  const serverEndpoint = connectionUrl
    ? connectionUrl.replace(/^wss?:\/\//, '')
    : `${serverInfo?.addresses?.[0] ?? 'connecting'}:${serverInfo?.port ?? 4747}`;

  return (
    <div className="app-container">
      <div className="ambient-glow ambient-glow--orange" />
      <div className="ambient-glow ambient-glow--teal" />

      <header className="app-header">
        <div className="header-brand">
          <Logo size={31} />
          <div>
            <h1>TetherCam</h1>
            <span>LIVE PRODUCTION CONSOLE</span>
          </div>
        </div>
        <nav className="top-nav" aria-label="Application menu">
          <span>File</span>
          <span>Edit</span>
          <span>View</span>
          <span>Window</span>
          <span>Help</span>
        </nav>
        <div className="header-actions">
          <div className="header-device-count"><span className="status-dot status-dot--online" /> {connectedDevices.length} connected</div>
          <div className="header-connection"><Icon name="wifi" size={15} /> {serverEndpoint}</div>
        </div>
      </header>

      <main className="dashboard">
        <aside className="sidebar">
          <section className="sidebar-card connection-card">
            <div className="section-heading">
              <div>
                <div className="eyebrow">CONNECTION</div>
                <h2>Desktop link</h2>
              </div>
              <span className="status-chip status-chip--online"><span className="status-dot" /> ONLINE</span>
            </div>

            <div className="connection-qr-row">
              <div className="qr-frame">
                {qrCodeUrl ? <img src={qrCodeUrl} alt="Scan to connect a phone" /> : <Icon name="scan" size={22} />}
              </div>
              <div className="connection-copy">
                <span>Scan or use</span>
                <code>{serverEndpoint}</code>
                <p>Connect a phone on the same network.</p>
              </div>
            </div>

            <div className="pairing-token-row">
              <div className="pairing-token-head">
                <span className="field-label">PAIRING TOKEN</span>
                <button
                  type="button"
                  className="token-toggle"
                  onClick={() => setTokenVisible((visible) => !visible)}
                >
                  {tokenVisible ? 'Hide' : 'Show'}
                </button>
              </div>
              <code className="pairing-token-value">
                {tokenVisible ? (pairingToken || 'Not set') : (pairingToken ? '••••••••••••' : 'Not set')}
              </code>
              <button
                type="button"
                className="sidebar-action sidebar-action--outline"
                onClick={() => void rotatePairingToken()}
              >
                <Icon name="refresh" size={15} /> Rotate token
              </button>
              <p className="sidebar-helper">Phones must include this token (scanned from the QR) to connect.</p>
            </div>

            {allAddresses.length > 0 && (
              <div className="address-list">
                <span className="field-label">AVAILABLE IPS</span>
                {allAddresses.map((address) => <code key={address}>ws://{address}:{serverInfo?.port ?? 4747}</code>)}
              </div>
            )}

            <button type="button" className="sidebar-action sidebar-action--outline" onClick={() => void searchDevices()}>
              <Icon name="refresh" size={15} />
              <span>Scan All</span>
              <Icon name="scan" size={14} />
            </button>
            {searchStatus && <p className="status-message">{searchStatus}</p>}
          </section>

          <section className="sidebar-card add-phone-card">
            <div className="section-heading">
              <div>
                <div className="eyebrow">ADD PHONE</div>
                <h2>Invite a source</h2>
              </div>
              <Icon name="phone" size={17} />
            </div>
            <p className="sidebar-helper">Found phones on your LAN appear here. You can also enter an IP address directly.</p>
            <div className="manual-add-row">
              <input
                ref={phoneIpRef}
                type="text"
                className="manual-ip-input"
                placeholder="Phone IP e.g. 192.168.1.42"
                value={phoneIpInput}
                onChange={(event) => setPhoneIpInput(event.target.value)}
                onKeyDown={(event) => event.key === 'Enter' && void addPhoneManually()}
              />
              <button type="button" className="invite-button" onClick={() => void addPhoneManually()}>Invite</button>
            </div>
            {inviteStatus && <p className="status-message">{inviteStatus}</p>}
            <div className="discovered-list">
              {discoveredPhones.length === 0 ? (
                <p className="side-empty">No phones found. Open TetherCam on a phone, then scan the network.</p>
              ) : (
                discoveredPhones.map((phone) => (
                  <div key={phone.id} className="discovered-item">
                    <div className="discovered-copy">
                      <strong>{phone.name}</strong>
                      <span>{phone.ip}{phone.bluetoothAddress ? ' · Bluetooth ready' : ''}</span>
                    </div>
                    <button type="button" className="mini-invite" onClick={() => void invitePhone(phone.ip, phone.name)}>
                      {phone.status === 'waiting' ? 'Waiting…' : 'Invite'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="sidebar-card usb-card">
            <div className="section-heading">
              <div>
                <div className="eyebrow">USB (ADB)</div>
                <h2>Wired connection</h2>
              </div>
              <Icon name="usb" size={17} />
            </div>
            <p className="sidebar-helper">Scan, forward the port, and launch the mobile app over USB.</p>
            <p className="usb-status"><span className="status-dot status-dot--warning" /> {usbStatus}</p>
            {usbDevices.length > 0 && (
              <div className="usb-list">
                {usbDevices.map((usbDevice) => {
                  const alreadyConnected = connectedDevices.some(
                    (device) => device.connectionType === 'usb' && (device.ip === '127.0.0.1' || device.model === usbDevice.model || device.name.includes(usbDevice.model ?? usbDevice.id)),
                  );
                  return (
                    <div key={usbDevice.id} className="usb-item">
                      <div>
                        <strong>{usbDevice.model ?? usbDevice.id}</strong>
                        <span>{usbDevice.status ?? 'unknown'}</span>
                      </div>
                      {alreadyConnected ? <span className="status-chip status-chip--online">CONNECTED</span> : <button type="button" className="mini-invite" onClick={() => void launchAppOnPhone(usbDevice.id)}>Launch</button>}
                    </div>
                  );
                })}
              </div>
            )}
            <button type="button" className="sidebar-action sidebar-action--outline" onClick={() => void scanUsbAndForward()}>
              <Icon name="usb" size={15} /> Scan, Forward &amp; Launch
            </button>
          </section>

          <section className="sidebar-card stream-output-card">
            <div className="section-heading">
              <div>
                <div className="eyebrow">STREAM OUTPUT</div>
                <h2>Desktop destinations</h2>
              </div>
              <Icon name="radio" size={17} />
            </div>
            {outputDevice ? (
              <>
                <div className="output-target"><span className="status-dot status-dot--live" /><span>Program source</span><strong title={outputDevice.name}>{outputDevice.name}</strong></div>
                <button type="button" className={`output-button output-button--primary ${isVirtualCamActive ? 'is-active' : ''}`} onClick={() => void toggleVirtualCam()}>
                  <Icon name="radio" size={15} /> {isVirtualCamActive ? 'Stop Virtual Cam' : 'Start Virtual Cam'}
                </button>
                <button type="button" className="output-button" onClick={() => window.electronAPI.openProjector(outputDevice.id)}>
                  <Icon name="external" size={15} /> Open Borderless Projector
                </button>
                <button type="button" className="output-button" onClick={() => void handleSnapshot()}>
                  <Icon name="camera" size={15} /> Capture Snapshot
                </button>
                <button type="button" className={`output-button ${isRecording ? 'is-recording' : ''}`} onClick={() => void toggleRecording()}>
                  <span className="record-dot" /> {isRecording ? 'Stop Recording' : 'Record Stream'}
                </button>
                {recordingSavedPath && (
                  <button type="button" className="sidebar-helper recording-link" onClick={() => void window.electronAPI.showItemInFolder(recordingSavedPath)}>
                    Saved: {recordingSavedPath.split(/[\\/]/).pop()}
                  </button>
                )}
                {isVirtualCamActive && virtualCamStats && (
                  <p className="status-message">
                    Virtual cam: {virtualCamStats.status}
                    {virtualCamStats.bytesPerSecond ? ` · ${(virtualCamStats.bytesPerSecond / 1000).toFixed(0)} kbps` : ''}
                  </p>
                )}
                <div className="output-help">
                  <strong>Desktop output</strong>
                  <span>Use the borderless projector as a browser or window source in OBS.</span>
                  <code>http://localhost:4747/?projector=true&amp;deviceId={outputDevice.id}</code>
                </div>
              </>
            ) : (
              <p className="side-empty">Select a connected source to enable virtual camera, projector, snapshot, and recording output.</p>
            )}
            {controlStatus && <p className="status-message status-message--accent">{controlStatus}</p>}
          </section>

          <section className="sidebar-card diagnostics-card">
            <div className="section-heading">
              <div>
                <div className="eyebrow">DIAGNOSTICS</div>
                <h2>Connection log</h2>
              </div>
              <span className="log-count">{diagnosticLogs.length}</span>
            </div>
            {logPath && (
              <button type="button" className="sidebar-action sidebar-action--outline" onClick={() => void window.electronAPI.showItemInFolder(logPath)}>
                <Icon name="external" size={14} /> Open log folder
              </button>
            )}
            <div className="diagnostic-panel">
              {diagnosticLogs.length === 0 ? <p className="side-empty">No logs yet</p> : diagnosticLogs.map((line, index) => <p key={`${index}-${line}`} className="diag-line">{line}</p>)}
            </div>
          </section>
        </aside>

        <section className="main-stage">
          <div className="production-workspace">
            <ProductionPanel
              variant="preview"
              device={selectedDevice}
              stats={selectedStats}
              onStatsUpdate={handleStatsUpdate}
              onCommand={(deviceId, command) => void sendDeviceCommand(deviceId, command)}
              onFullscreen={requestFullscreen}
              onProjector={(deviceId) => void window.electronAPI.openProjector(deviceId)}
              onDisconnect={(deviceId) => void disconnectDevice(deviceId)}
            />
            <TransitionPanel
              previewDevice={selectedDevice}
              liveDevice={liveDevice}
              transitionType={transitionType}
              duration={transitionDuration}
              onTransitionTypeChange={setTransitionType}
              onDurationChange={setTransitionDuration}
              onApply={applyTransition}
              onToPreview={moveLiveToPreview}
              statusMessage={controlStatus}
            />
            <ProductionPanel
              variant="live"
              device={liveDevice}
              stats={liveStats}
              isVirtualCamActive={isVirtualCamActive}
              isRecording={isRecording}
              onStatsUpdate={handleStatsUpdate}
              onCommand={(deviceId, command) => void sendDeviceCommand(deviceId, command)}
              onFullscreen={requestFullscreen}
              onProjector={(deviceId) => void window.electronAPI.openProjector(deviceId)}
              onDisconnect={(deviceId) => void disconnectDevice(deviceId)}
              onRecordingSaved={(filePath) => {
                setRecordingSavedPath(filePath);
                setIsRecording(false);
                setControlStatus(`Recording saved: ${filePath}`);
              }}
              onRecordingError={(message) => {
                setIsRecording(false);
                setControlStatus(`Recording failed: ${message}`);
              }}
            />
          </div>

          <section className="devices-section">
            <div className="devices-toolbar">
              <div className="devices-title">
                <div className="eyebrow">CONNECTED DEVICES</div>
                <h2>Sources <span>{connectedDevices.length}</span></h2>
              </div>
              <div className="devices-tools">
                <div className="filter-tabs" role="tablist" aria-label="Filter devices">
                  {filterOptions.map((option) => (
                    <button type="button" key={option.value} className={`filter-tab ${deviceFilter === option.value ? 'is-active' : ''}`} onClick={() => setDeviceFilter(option.value)} aria-selected={deviceFilter === option.value} role="tab">
                      {option.value === 'all' ? <Icon name="grid" size={13} /> : <Icon name="phone" size={13} />}
                      {option.label}
                    </button>
                  ))}
                </div>
                <label className="sort-control">Sort by:
                  <select aria-label="Sort devices" defaultValue="name">
                    <option value="name">Name</option>
                  </select>
                  <Icon name="chevron" size={13} />
                </label>
                <div className="view-toggle" aria-label="Device view">
                  <button type="button" className={deviceView === 'grid' ? 'is-active' : ''} aria-label="Grid view" aria-pressed={deviceView === 'grid'} onClick={() => setDeviceView('grid')}><Icon name="grid" size={15} /></button>
                  <button type="button" className={deviceView === 'list' ? 'is-active' : ''} aria-label="List view" aria-pressed={deviceView === 'list'} onClick={() => setDeviceView('list')}><Icon name="list" size={15} /></button>
                </div>
              </div>
            </div>

            {connectedDevices.length > 0 && visibleDevices.length === 0 && <div className="device-filter-empty">No devices match this filter.</div>}
            {connectedDevices.length === 0 && (
              <div className="devices-empty-state">
                <div className="devices-empty-icon"><Icon name="phone" size={22} /></div>
                <div><strong>No cameras connected</strong><span>Invite a phone from the sidebar to start building your production.</span></div>
                <button type="button" className="empty-action" onClick={focusAddPhone}>Add a phone <Icon name="arrow-right" size={14} /></button>
              </div>
            )}

            <div className={`device-grid ${deviceView === 'list' ? 'device-grid--list' : ''}`}>
              {visibleDevices.map((device) => (
                <DeviceCard
                  key={device.id}
                  device={device}
                  selected={previewDeviceId === device.id}
                  live={programDeviceId === device.id}
                  stats={streamStats[device.id]}
                  onSelect={setSelectedDeviceId}
                  onCommand={(deviceId, command) => void sendDeviceCommand(deviceId, command)}
                  onProjector={(deviceId) => void window.electronAPI.openProjector(deviceId)}
                  onDisconnect={(deviceId) => void disconnectDevice(deviceId)}
                />
              ))}
              <AddDeviceCard onClick={focusAddPhone} />
            </div>
          </section>
        </section>
      </main>
    </div>
  );
};

const App: React.FC = () => {
  const searchParams = new URLSearchParams(window.location.search);
  const isProjector = searchParams.get('projector') === 'true';
  const projectorDeviceId = searchParams.get('deviceId');

  if (isProjector && projectorDeviceId) {
    return <ProjectorView deviceId={projectorDeviceId} />;
  }

  return <MainView />;
};

export default App;
