import {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  screen,
  dialog,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SignalingServer } from './server/signaling-server.js';
import { ConnectionManager } from './server/connection-manager.js';
import { DiscoveryService } from './server/discovery-service.js';
import { MediaPipeline } from './server/media-pipeline.js';
import { UsbService } from './server/usb-service.js';
import {
  getConnectionUrl as resolveConnectionUrl,
  getAllLocalAddresses,
  getUsableLocalAddresses,
  getPrimaryLocalAddress,
  detectPrimaryAddress,
} from './server/network-utils.js';
import { invitePhoneViaWifi, probePhone, probePhoneDetails } from './server/invite-client.js';
import { scanSubnetForPhones } from './server/subnet-scan.js';
import { AppLogger } from './server/logger.js';
import {
  APP_NAME,
  PROTOCOL_VERSION,
  DEFAULT_SIGNALING_PORT,
  INVITE_PORT,
  sanitizeToken,
} from './server/protocol.js';

let _dirname = '';
try {
  _dirname = __dirname;
} catch {
  _dirname = path.dirname(fileURLToPath(import.meta.url));
}

let mainWindow: BrowserWindow | null = null;
let projectorWindow: BrowserWindow | null = null;
let projectorDeviceId: string | null = null;
let tray: Tray | null = null;
let signalingServer: SignalingServer | null = null;
let connectionManager: ConnectionManager | null = null;
let discoveryService: DiscoveryService | null = null;
let mediaPipeline: MediaPipeline | null = null;
let usbService: UsbService | null = null;
let logger: AppLogger | null = null;
let isQuitting = false;
let pairingToken = '';
let signalingPort = DEFAULT_SIGNALING_PORT;
let localDeviceName = os.hostname();

const trustedWebContents = new Set<number>();

app.setName(APP_NAME);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

interface AppSettings {
  pairingToken: string;
  windowBounds?: { width: number; height: number; x?: number; y?: number };
  projectorBounds?: { width: number; height: number };
}

function settingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings(): AppSettings {
  const defaults: AppSettings = { pairingToken: '' };
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      pairingToken: sanitizeToken(parsed.pairingToken),
      windowBounds: parsed.windowBounds,
      projectorBounds: parsed.projectorBounds,
    };
  } catch {
    return defaults;
  }
}

function saveSettings(settings: AppSettings): void {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) {
    logger?.warn(`Failed to persist settings: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function generatePairingToken(): string {
  const bytes = new Uint8Array(8);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

let settings: AppSettings = { pairingToken: '' };

function logInfo(message: string): void {
  logger?.info(message);
}

function logWarn(message: string): void {
  logger?.warn(message);
}

/** Send an event to every trusted renderer window (main + projector). */
function broadcastToWindows(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    const id = win.webContents.id;
    if (!trustedWebContents.has(id)) continue;
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch {
      // window may be closing
    }
  }
}

function getAppIconPath(): string {
  const candidates = [
    path.join(process.resourcesPath ?? '', 'icon.png'),
    path.join(_dirname, process.env.VITE_DEV_SERVER_URL ? '../public' : '../dist', 'android-chrome-512x512.png'),
    path.join(_dirname, process.env.VITE_DEV_SERVER_URL ? '../public' : '../dist', 'icon.png'),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return candidates[1];
}

function getTrayIconPath(): string {
  const base = process.env.VITE_DEV_SERVER_URL ? '../public' : '../dist';
  return path.join(_dirname, base, 'icon.png');
}

function registerTrustedWindow(win: BrowserWindow): void {
  trustedWebContents.add(win.webContents.id);
  win.webContents.on('destroyed', () => {
    trustedWebContents.delete(win.webContents.id);
  });
  // Block navigation to external pages and new-window popups from renderer content.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const allowedPrefixes = [
      process.env.VITE_DEV_SERVER_URL ?? '',
      'file://',
    ].filter(Boolean);
    if (!allowedPrefixes.some((prefix) => url.startsWith(prefix))) {
      event.preventDefault();
    }
  });
}

function createWindow(): void {
  const bounds: { width?: number; height?: number; x?: number; y?: number } = settings.windowBounds ?? {};
  mainWindow = new BrowserWindow({
    width: bounds.width ?? 1280,
    height: bounds.height ?? 820,
    ...(typeof bounds.x === 'number' && typeof bounds.y === 'number'
      ? { x: bounds.x, y: bounds.y }
      : {}),
    minWidth: 960,
    minHeight: 600,
    title: APP_NAME,
    backgroundColor: '#0a0a0f',
    icon: getAppIconPath(),
    titleBarStyle: 'hiddenInset',
    frame: process.platform === 'darwin' ? false : true,
    show: false,
    webPreferences: {
      preload: path.join(_dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Media streams from WebRTC need autoplay without user gesture.
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  registerTrustedWindow(mainWindow);

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    if (process.env.TETHERCAM_OPEN_DEVTOOLS) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    void mainWindow.loadFile(path.join(_dirname, '../dist/index.html'));
  }

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    if (tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    settings = { ...settings, windowBounds: { width: b.width, height: b.height, x: b.x, y: b.y } };
    saveSettings(settings);
  };
  mainWindow.on('resize', persistBounds);
  mainWindow.on('move', persistBounds);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

let trayRebuild: (() => void) | null = null;

function createTray(): void {
  let icon = nativeImage.createFromPath(getTrayIconPath());
  if (icon.isEmpty()) icon = nativeImage.createFromPath(getAppIconPath());
  if (icon.isEmpty()) return;
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip(APP_NAME);

  trayRebuild = () => {
    if (!tray) return;
    const connectedCount = connectionManager?.getDevices().length ?? 0;
    const contextMenu = Menu.buildFromTemplate([
      {
        label: `Show ${APP_NAME}`,
        click: () => {
          mainWindow?.show();
          mainWindow?.focus();
        },
      },
      { label: `Connected phones: ${connectedCount}`, enabled: false },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          isQuitting = true;
          tray?.destroy();
          tray = null;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(contextMenu);
  };

  trayRebuild();
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

function createApplicationMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [{ role: 'appMenu' as const }]
      : [
          {
            label: 'File',
            submenu: [
              {
                label: 'Quit',
                accelerator: 'CmdOrCtrl+Q',
                click: () => {
                  isQuitting = true;
                  app.quit();
                },
              },
            ],
          },
        ]),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'close' },
        ...(isMac ? [{ role: 'front' as const }] : []),
      ],
    },
    {
      role: 'help',
      submenu: [
        {
          label: 'Open Logs Folder',
          click: () => {
            const logDir = logger?.getLogPath();
            if (logDir) void shell.showItemInFolder(logDir);
          },
        },
        {
          label: 'About TetherCam',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: `About ${APP_NAME}`,
              message: `${APP_NAME} ${app.getVersion()}`,
              detail: `Phone-to-PC live camera streaming.\nSignaling port: ${signalingPort}\nProtocol: v${PROTOCOL_VERSION}\nElectron ${process.versions.electron} · Node ${process.versions.node}`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function startServices(): Promise<void> {
  logger = new AppLogger(path.join(app.getPath('userData'), 'logs'));

  connectionManager = new ConnectionManager();
  discoveryService = new DiscoveryService(logger);
  mediaPipeline = new MediaPipeline({ logger, rtspPort: 8554 });
  usbService = new UsbService();

  // Prefer the OS default-route address when resolving the share URL.
  await detectPrimaryAddress();

  signalingServer = new SignalingServer(DEFAULT_SIGNALING_PORT, connectionManager, {
    portRange: 10,
    getPairingToken: () => pairingToken,
    logger,
  });

  try {
    await signalingServer.start();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`Failed to start signaling server: ${message}`);
    void dialog.showErrorBox(
      'TetherCam could not start',
      `The signaling server could not bind to a port near ${DEFAULT_SIGNALING_PORT}.\n\n${message}\n\nClose any other TetherCam instance or change the firewall settings and restart.`,
    );
    return;
  }
  signalingPort = signalingServer.getPort();
  discoveryService.setSignalingPort(signalingPort);
  discoveryService.start();

  logInfo(`Signaling server running on port ${signalingPort} (primary ${getPrimaryLocalAddress()})`);

  connectionManager.on('device-connected', (device) => {
    broadcastToWindows('device-connected', device);
    logInfo(`[Connection] Device connected: ${device.name} (${device.ip})`);
    updateTrayMenu();
  });

  connectionManager.on('device-reconnected', (device) => {
    broadcastToWindows('device-connected', device);
    logInfo(`[Connection] Device reconnected: ${device.name} (${device.ip})`);
  });

  connectionManager.on('device-disconnected', (deviceId) => {
    broadcastToWindows('device-disconnected', deviceId);
    logInfo(`[Connection] Device disconnected: ${deviceId}`);
    updateTrayMenu();
  });

  connectionManager.on('device-updated', (device) => {
    broadcastToWindows('device-updated', device);
  });

  connectionManager.on('stream-stats', (stats) => {
    broadcastToWindows('stream-stats', stats);
  });

  discoveryService.on('device-discovered', (device) => {
    broadcastToWindows('device-discovered', device);
    logInfo(`[Discovery] Found ${device.name} at ${device.ip}:${device.invitePort}`);
  });

  discoveryService.on('device-updated', (device) => {
    broadcastToWindows('device-discovered', device);
  });

  discoveryService.on('device-lost', (id) => {
    broadcastToWindows('device-lost', id);
  });

  signalingServer.on('sdp-offer', (data) => {
    broadcastToWindows('sdp-offer', data);
    logInfo(`[Signaling] SDP offer from ${data.clientIp ?? 'unknown'}`);
  });

  signalingServer.on('ice-candidate', (data) => {
    broadcastToWindows('ice-candidate', data);
  });

  signalingServer.on('log', (line) => {
    broadcastToWindows('diagnostic-log', `${new Date().toISOString()} ${line}`);
  });

  mediaPipeline.on('status', (stats) => {
    broadcastToWindows('virtual-cam-status', stats);
  });

  mediaPipeline.on('stats', (stats) => {
    broadcastToWindows('virtual-cam-stats', stats);
  });

  // Relay local ICE candidates for the background (virtual camera) pipeline.
  mediaPipeline.on('local-candidate', (candidate) => {
    if (projectorDeviceId && connectionManager) {
      connectionManager.sendCommand(projectorDeviceId, 'ice-candidate', candidate);
    }
  });
}

function updateTrayMenu(): void {
  trayRebuild?.();
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  return trustedWebContents.has(event.sender.id);
}

function ensureTrusted<T>(event: IpcMainInvokeEvent, value: T): T {
  if (!isTrustedSender(event)) {
    throw new Error('Untrusted IPC sender');
  }
  return value;
}

function setupIpcHandlers(): void {
  ipcMain.handle('get-devices', (event) => {
    ensureTrusted(event, null);
    return connectionManager?.getDevices() ?? [];
  });

  ipcMain.handle('get-server-info', (event) => {
    ensureTrusted(event, null);
    return {
      port: signalingPort,
      addresses: signalingServer?.getLocalAddresses() ?? [],
      usableAddresses: signalingServer?.getUsableAddresses() ?? [],
      primaryAddress: signalingServer?.getPrimaryLocalAddress() ?? getPrimaryLocalAddress(),
      pairingToken,
      hostname: localDeviceName,
      protocolVersion: PROTOCOL_VERSION,
      platform: process.platform,
      appVersion: app.getVersion(),
      iceServers: signalingServer?.getIceServers() ?? [],
    };
  });

  ipcMain.handle('get-ice-servers', (event) => {
    ensureTrusted(event, null);
    return signalingServer?.getIceServers() ?? [];
  });

  ipcMain.handle('get-app-info', (event) => {
    ensureTrusted(event, null);
    return {
      version: app.getVersion(),
      name: APP_NAME,
      protocolVersion: PROTOCOL_VERSION,
      logPath: logger?.getLogPath() ?? null,
      userData: app.getPath('userData'),
    };
  });

  ipcMain.handle('send-command', (event, deviceId: string, command: string, payload: unknown) => {
    ensureTrusted(event, null);
    if (typeof deviceId !== 'string' || typeof command !== 'string') return false;
    return connectionManager?.sendCommand(deviceId, command, payload) ?? false;
  });

  ipcMain.handle('broadcast-command', (event, command: string, payload: unknown) => {
    ensureTrusted(event, null);
    if (typeof command !== 'string') return 0;
    return connectionManager?.broadcastCommand(command, payload) ?? 0;
  });

  ipcMain.handle('disconnect-device', (event, deviceId: string) => {
    ensureTrusted(event, null);
    return connectionManager?.disconnectDevice(deviceId) ?? false;
  });

  ipcMain.handle('start-virtual-camera', async (event, deviceId: string, offer: string) => {
    ensureTrusted(event, null);
    if (!mediaPipeline) throw new Error('Media pipeline not initialized');
    projectorDeviceId = deviceId;
    const answer = await mediaPipeline.createPeerConnection(offer);
    logInfo(`[Virtual Camera] Started background WebRTC stream for ${deviceId}`);
    return answer;
  });

  ipcMain.handle('stop-virtual-camera', async (event) => {
    ensureTrusted(event, null);
    if (!mediaPipeline) return false;
    mediaPipeline.stop();
    logInfo('[Virtual Camera] Stopped stream and background pipeline');
    return true;
  });

  ipcMain.handle('get-media-pipeline-stats', (event) => {
    ensureTrusted(event, null);
    return mediaPipeline?.getStats() ?? null;
  });

  ipcMain.handle('start-recording', async (event, deviceId: string, outputPath?: string) => {
    ensureTrusted(event, null);
    if (!mediaPipeline) return null;
    const target = await mediaPipeline.startRecording(outputPath);
    logInfo(`[Recording] Started for ${deviceId}: ${target ?? 'failed'}`);
    return target;
  });

  ipcMain.handle('stop-recording', async (event) => {
    ensureTrusted(event, null);
    return (await mediaPipeline?.stopRecording()) ?? null;
  });

  ipcMain.handle('capture-snapshot', async (event, deviceId: string) => {
    ensureTrusted(event, null);
    logInfo(`[Snapshot] Capture requested for ${deviceId}`);
    broadcastToWindows('capture-snapshot-request', deviceId);
    return true;
  });

  ipcMain.handle('save-snapshot', async (event, dataUrl: string, suggestedName?: string) => {
    ensureTrusted(event, null);
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
      throw new Error('Invalid snapshot payload');
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeName = typeof suggestedName === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(suggestedName)
      ? `${suggestedName}_`
      : '';
    const filename = `TetherCam_${safeName}snapshot_${timestamp}.png`;
    const picturesPath = app.getPath('pictures');
    const filePath = path.join(picturesPath, filename);
    const base64Data = dataUrl.replace(/^data:image\/png;base64,/, '');
    fs.writeFileSync(filePath, base64Data, 'base64');
    logInfo(`[Snapshot] Saved to ${filePath}`);
    return filePath;
  });

  ipcMain.handle('save-recording', async (event, data: ArrayBuffer | Uint8Array, suggestedName?: string) => {
    ensureTrusted(event, null);
    if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) {
      throw new Error('Invalid recording payload');
    }
    const buffer = data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.from(data.buffer);
    if (buffer.byteLength === 0) throw new Error('Empty recording');
    if (buffer.byteLength > 4 * 1024 * 1024 * 1024) throw new Error('Recording too large');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeName = typeof suggestedName === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(suggestedName)
      ? `${suggestedName}_`
      : '';
    const filename = `TetherCam_${safeName}recording_${stamp}.webm`;
    const dir = app.getPath('videos');
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, filename);
    fs.writeFileSync(filePath, buffer);
    logInfo(`[Recording] Saved to ${filePath}`);
    return filePath;
  });

  ipcMain.handle('show-item-in-folder', (event, filePath: string) => {
    ensureTrusted(event, null);
    if (typeof filePath === 'string' && filePath.length > 0) {
      shell.showItemInFolder(filePath);
    }
  });

  ipcMain.handle('get-usb-devices', async (event) => {
    ensureTrusted(event, null);
    return (await usbService?.getConnectedDevices()) ?? [];
  });

  ipcMain.handle('enable-usb-forwarding', async (event, deviceId: string) => {
    ensureTrusted(event, null);
    const result = await usbService?.enableForwarding(deviceId, signalingPort, {
      invitePort: INVITE_PORT,
    });
    const ok = Boolean(result?.reverse);
    logInfo(
      `[USB] Forwarding for ${deviceId}: reverse=${result?.reverse ? 'ok' : 'failed'} forward=${result?.forward ? 'ok' : 'skipped'}`,
    );
    return ok;
  });

  ipcMain.handle('disable-usb-forwarding', async (event, deviceId: string) => {
    ensureTrusted(event, null);
    await usbService?.disableForwarding(deviceId, signalingPort);
    return true;
  });

  ipcMain.handle('launch-phone-app', async (event, deviceId: string) => {
    ensureTrusted(event, null);
    const ok = (await usbService?.launchApp(deviceId)) ?? false;
    logInfo(`[USB] Launch app on ${deviceId}: ${ok ? 'ok' : 'failed'}`);
    return ok;
  });

  ipcMain.handle('is-adb-available', async (event) => {
    ensureTrusted(event, null);
    return (await usbService?.isAdbAvailable()) ?? false;
  });

  ipcMain.handle('get-connection-url', (event) => {
    ensureTrusted(event, null);
    return resolveConnectionUrl(signalingPort);
  });

  ipcMain.handle('get-all-addresses', (event) => {
    ensureTrusted(event, null);
    return getAllLocalAddresses();
  });

  ipcMain.handle('get-usable-addresses', (event) => {
    ensureTrusted(event, null);
    return getUsableLocalAddresses();
  });

  ipcMain.handle('get-pending-offer', (event, deviceId: string) => {
    ensureTrusted(event, null);
    return signalingServer?.getPendingOffer(deviceId) ?? null;
  });

  ipcMain.handle('clear-pending-offer', (event, deviceId: string) => {
    ensureTrusted(event, null);
    signalingServer?.clearPendingOffer(deviceId);
  });

  ipcMain.handle('get-discovered-devices', (event) => {
    ensureTrusted(event, null);
    return discoveryService?.getDiscoveredDevices() ?? [];
  });

  ipcMain.handle('scan-for-devices', async (event, options?: { subnet?: boolean }) => {
    ensureTrusted(event, null);
    discoveryService?.triggerScan();
    const waits: Promise<unknown>[] = [];
    if (options?.subnet !== false) {
      waits.push(
        scanSubnetForPhones({ timeoutMs: 2200 }).then((found) => {
          for (const phone of found) {
            discoveryService?.reportDevice({
              name: phone.name,
              ip: phone.ip,
              port: phone.invitePort,
              lastSeen: Date.now(),
              role: 'mobile',
              invitePort: phone.invitePort,
              source: 'subnet',
            });
          }
        }),
      );
    }
    await Promise.all(waits);
    return discoveryService?.getDiscoveredDevices() ?? [];
  });

  ipcMain.handle('invite-phone', async (event, phoneIp: string) => {
    ensureTrusted(event, null);
    const connectionUrl = resolveConnectionUrl(signalingPort);
    const url = pairingToken
      ? `${connectionUrl}?token=${encodeURIComponent(pairingToken)}`
      : connectionUrl;
    const result = await invitePhoneViaWifi(phoneIp, url, pairingToken);
    logInfo(
      `[Invite] ${phoneIp}: ${result.ok ? 'sent' : `failed (${result.error ?? 'unknown'})`}`,
    );
    return result;
  });

  ipcMain.handle('probe-phone', async (event, phoneIp: string) => {
    ensureTrusted(event, null);
    return probePhone(phoneIp);
  });

  ipcMain.handle('probe-phone-details', async (event, phoneIp: string) => {
    ensureTrusted(event, null);
    return probePhoneDetails(phoneIp);
  });

  ipcMain.handle('get-diagnostic-logs', (event) => {
    ensureTrusted(event, null);
    return logger?.getLines() ?? [];
  });

  ipcMain.handle('get-log-path', (event) => {
    ensureTrusted(event, null);
    return logger?.getLogPath() ?? null;
  });

  ipcMain.handle('rotate-pairing-token', (event) => {
    ensureTrusted(event, null);
    pairingToken = generatePairingToken();
    settings = { ...settings, pairingToken };
    saveSettings(settings);
    logInfo('[Security] Pairing token rotated');
    return pairingToken;
  });

  ipcMain.handle('get-pairing-token', (event) => {
    ensureTrusted(event, null);
    return pairingToken;
  });

  // Projector Window Management IPCs
  ipcMain.handle('open-projector', (event, deviceId: string) => {
    ensureTrusted(event, null);
    if (projectorWindow) {
      if (projectorDeviceId !== deviceId) {
        projectorDeviceId = deviceId;
        loadProjectorWindow(projectorWindow, deviceId);
      }
      projectorWindow.focus();
      return;
    }

    projectorDeviceId = deviceId;
    const bounds = settings.projectorBounds ?? { width: 640, height: 360 };
    projectorWindow = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      minWidth: 320,
      minHeight: 180,
      frame: false,
      transparent: false,
      alwaysOnTop: true,
      backgroundColor: '#0a0a0f',
      icon: getAppIconPath(),
      webPreferences: {
        preload: path.join(_dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    registerTrustedWindow(projectorWindow);
    loadProjectorWindow(projectorWindow, deviceId);

    projectorWindow.on('closed', () => {
      projectorWindow = null;
      projectorDeviceId = null;
    });
  });

  ipcMain.handle('close-projector', (event) => {
    ensureTrusted(event, null);
    if (projectorWindow) {
      const win = projectorWindow;
      projectorWindow = null;
      projectorDeviceId = null;
      win.close();
    }
  });

  ipcMain.handle('toggle-projector-always-on-top', (event) => {
    ensureTrusted(event, null);
    if (!projectorWindow) return false;
    const state = !projectorWindow.isAlwaysOnTop();
    projectorWindow.setAlwaysOnTop(state, 'screen-saver');
    return state;
  });

  ipcMain.handle('resize-projector', (event, width: number, height: number) => {
    ensureTrusted(event, null);
    if (!projectorWindow) return;
    const safeW = Math.max(320, Math.min(3840, Math.round(width)));
    const safeH = Math.max(180, Math.min(2160, Math.round(height)));
    projectorWindow.setSize(safeW, safeH, true);
    settings = { ...settings, projectorBounds: { width: safeW, height: safeH } };
    saveSettings(settings);
  });

  ipcMain.handle(
    'snap-projector',
    (event, position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right') => {
      ensureTrusted(event, null);
      if (!projectorWindow) return;
      const display = screen.getDisplayMatching(projectorWindow.getBounds());
      const { x, y, width, height } = display.workArea;
      const winBounds = projectorWindow.getBounds();
      let newX = x;
      let newY = y;
      if (position === 'top-right') newX = x + width - winBounds.width;
      else if (position === 'bottom-left') newY = y + height - winBounds.height;
      else if (position === 'bottom-right') {
        newX = x + width - winBounds.width;
        newY = y + height - winBounds.height;
      }
      projectorWindow.setBounds({ x: newX, y: newY, width: winBounds.width, height: winBounds.height }, true);
    },
  );

  ipcMain.handle('minimize-projector', (event) => {
    ensureTrusted(event, null);
    projectorWindow?.minimize();
  });
}

function loadProjectorWindow(win: BrowserWindow, deviceId: string): void {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    const url = new URL(devUrl);
    url.searchParams.set('projector', 'true');
    url.searchParams.set('deviceId', deviceId);
    void win.loadURL(url.toString());
    return;
  }
  const fileUrl = pathToFileURL(path.join(_dirname, '../dist/index.html'));
  fileUrl.searchParams.set('projector', 'true');
  fileUrl.searchParams.set('deviceId', deviceId);
  void win.loadURL(fileUrl.toString());
}

// Reject unhandled promise rejections so a failed optional subsystem never kills the app.
process.on('unhandledRejection', (reason) => {
  logWarn(`Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`);
});
process.on('uncaughtException', (err) => {
  logWarn(`Uncaught exception: ${err.message}`);
});

app.whenReady().then(async () => {
  settings = loadSettings();
  if (!settings.pairingToken) {
    settings.pairingToken = generatePairingToken();
    saveSettings(settings);
  }
  pairingToken = settings.pairingToken;
  localDeviceName = os.hostname();

  createApplicationMenu();
  setupIpcHandlers();
  createWindow();
  createTray();
  await startServices();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // Keep running in tray if available; otherwise quit.
    if (!tray) app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  } else {
    mainWindow?.show();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  // Best-effort: remove adb forward/reverse rules we created so a subsequent
  // USB session (or another tool) does not inherit stale port mappings.
  void usbService?.cleanup();
  signalingServer?.stop();
  discoveryService?.stop();
  mediaPipeline?.stop();
  logger?.close();
  tray?.destroy();
  tray = null;
});
