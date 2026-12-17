import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type {
  ConnectionType,
  DevicePlatform,
  StreamSettings,
  StreamStatsPayload,
} from './protocol.js';

export interface ConnectedDevice {
  id: string;
  /** Stable identifier supplied by the mobile app, survives reconnects. */
  clientId?: string;
  name: string;
  model: string;
  platform: DevicePlatform;
  ip: string;
  connectionType: ConnectionType;
  status: 'connected' | 'connecting' | 'disconnected' | 'buffering';
  connectedAt: Date;
  lastSeenAt: Date;
  streamSettings: StreamSettings;
  battery: number | null;
  temperature: number | null;
  appVersion?: string;
  protocolVersion?: number;
  capabilities: string[];
  stats: StreamStatsPayload;
  ws: WebSocket | null;
}

export interface PublicConnectedDevice {
  id: string;
  clientId?: string;
  name: string;
  model: string;
  platform: DevicePlatform;
  ip: string;
  connectionType: ConnectionType;
  status: ConnectedDevice['status'];
  connectedAt: string;
  lastSeenAt: string;
  streamSettings: StreamSettings;
  battery: number | null;
  temperature: number | null;
  appVersion?: string;
  protocolVersion?: number;
  capabilities: string[];
  stats: StreamStatsPayload;
}

export interface AddDeviceInfo {
  name: string;
  model: string;
  platform: DevicePlatform;
  ip: string;
  connectionType: ConnectionType;
  ws: WebSocket;
  clientId?: string;
  appVersion?: string;
  protocolVersion?: number;
  capabilities?: string[];
}

const DEFAULT_STREAM_SETTINGS: StreamSettings = {
  resolution: '1080p',
  fps: 30,
  bitrate: 8000,
  codec: 'H.264',
};

export class ConnectionManager extends EventEmitter {
  private devices: Map<string, ConnectedDevice> = new Map();
  private byClientId: Map<string, string> = new Map();
  /** Stable id -> clientId memory so a quick reconnect reuses the same id even
   *  if the mobile app does not send a clientId on every reconnect. */
  private recentIds: Map<string, { clientId?: string; expiresAt: number }> = new Map();
  private readonly recentIdTtlMs = 120_000;

  private pruneRecentIds(): void {
    const now = Date.now();
    for (const [key, value] of this.recentIds) {
      if (value.expiresAt <= now) this.recentIds.delete(key);
    }
  }

  /** Register a new device connection from a WebSocket handshake. */
  addDevice(info: AddDeviceInfo): ConnectedDevice {
    this.pruneRecentIds();
    const existingId = info.clientId ? this.byClientId.get(info.clientId) : undefined;
    const existing = existingId ? this.devices.get(existingId) : undefined;

    if (existing) {
      // Same phone reconnecting: keep the stable id so the renderer can keep
      // its preview/live bindings, but swap the transport socket.
      const previousWs = existing.ws;
      existing.ws = info.ws;
      existing.name = info.name;
      existing.model = info.model;
      existing.platform = info.platform;
      existing.ip = info.ip;
      existing.connectionType = info.connectionType;
      existing.status = 'connected';
      existing.lastSeenAt = new Date();
      existing.appVersion = info.appVersion ?? existing.appVersion;
      existing.protocolVersion = info.protocolVersion ?? existing.protocolVersion;
      existing.capabilities = info.capabilities ?? existing.capabilities;
      if (previousWs && previousWs !== info.ws && previousWs.readyState === 1) {
        try {
          previousWs.close(4000, 'Replaced by new connection');
        } catch {
          // ignore
        }
      }
      this.devices.set(existing.id, existing);
      this.emit('device-updated', this.sanitizeDevice(existing));
      this.emit('device-reconnected', this.sanitizeDevice(existing));
      return existing;
    }

    // Reuse the id from a very recent disconnect of the same clientId so the
    // renderer keeps its preview/live source bindings across quick reconnects.
    let id: string = randomUUID();
    for (const [candidateId, memory] of this.recentIds) {
      if (info.clientId && memory.clientId === info.clientId) {
        id = candidateId;
        this.recentIds.delete(candidateId);
        break;
      }
    }
    const now = new Date();
    const device: ConnectedDevice = {
      id,
      clientId: info.clientId,
      name: info.name,
      model: info.model,
      platform: info.platform,
      ip: info.ip,
      connectionType: info.connectionType,
      status: 'connected',
      connectedAt: now,
      lastSeenAt: now,
      streamSettings: { ...DEFAULT_STREAM_SETTINGS },
      battery: null,
      temperature: null,
      appVersion: info.appVersion,
      protocolVersion: info.protocolVersion,
      capabilities: info.capabilities ?? [],
      stats: {},
      ws: info.ws,
    };

    this.devices.set(id, device);
    if (info.clientId) this.byClientId.set(info.clientId, id);
    this.emit('device-connected', this.sanitizeDevice(device));
    return device;
  }

  /**
   * Remove a device. When `ws` is provided, the removal only happens if that
   * socket is still the active transport (guards against a stale socket's
   * close event racing a fresh reconnect).
   */
  removeDevice(deviceId: string, ws?: WebSocket): boolean {
    const device = this.devices.get(deviceId);
    if (!device) return false;
    if (ws && device.ws && device.ws !== ws) return false;

    device.status = 'disconnected';
    const socket = device.ws;
    device.ws = null;
    if (socket && socket.readyState === 1) {
      try {
        socket.close(1000, 'Device disconnected');
      } catch {
        // ignore
      }
    }
    this.devices.delete(deviceId);
    if (device.clientId) {
      this.byClientId.delete(device.clientId);
      this.recentIds.set(deviceId, {
        clientId: device.clientId,
        expiresAt: Date.now() + this.recentIdTtlMs,
      });
    }
    this.emit('device-disconnected', deviceId);
    return true;
  }

  /** Update device metadata (battery, temp, stream settings, etc.). */
  updateDevice(deviceId: string, updates: Partial<ConnectedDevice>): boolean {
    const device = this.devices.get(deviceId);
    if (!device) return false;
    const { id, ws, ...safeUpdates } = updates;
    void id;
    void ws;
    Object.assign(device, safeUpdates, { lastSeenAt: new Date() });
    this.emit('device-updated', this.sanitizeDevice(device));
    return true;
  }

  /** Record the latest transport-level statistics reported by a device. */
  updateStats(deviceId: string, stats: StreamStatsPayload): boolean {
    const device = this.devices.get(deviceId);
    if (!device) return false;
    device.stats = { ...device.stats, ...stats };
    device.lastSeenAt = new Date();
    this.emit('stream-stats', { deviceId, ...device.stats });
    return true;
  }

  /** Mark a device as recently active (heartbeat accounting). */
  touchDevice(deviceId: string): void {
    const device = this.devices.get(deviceId);
    if (device) device.lastSeenAt = new Date();
  }

  /** Send a control command to a specific device via WebSocket. */
  sendCommand(deviceId: string, command: string, payload?: unknown): boolean {
    const device = this.devices.get(deviceId);
    const socket = device?.ws;
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(JSON.stringify({ type: 'command', command, payload }));
      device.lastSeenAt = new Date();
      return true;
    } catch {
      return false;
    }
  }

  /** Broadcast a control command to every connected device. */
  broadcastCommand(command: string, payload?: unknown): number {
    let sent = 0;
    for (const id of this.devices.keys()) {
      if (this.sendCommand(id, command, payload)) sent += 1;
    }
    return sent;
  }

  disconnectDevice(deviceId: string): boolean {
    return this.removeDevice(deviceId);
  }

  getDevices(): PublicConnectedDevice[] {
    return Array.from(this.devices.values()).map((d) => this.sanitizeDevice(d));
  }

  getDevice(deviceId: string): ConnectedDevice | undefined {
    return this.devices.get(deviceId);
  }

  hasDevice(deviceId: string): boolean {
    return this.devices.has(deviceId);
  }

  getDeviceByClientId(clientId: string): ConnectedDevice | undefined {
    const id = this.byClientId.get(clientId);
    return id ? this.devices.get(id) : undefined;
  }

  /** Returns devices that have not sent any traffic within the given window. */
  getStaleDevices(maxIdleMs: number): ConnectedDevice[] {
    const cutoff = Date.now() - maxIdleMs;
    return Array.from(this.devices.values()).filter(
      (d) => d.lastSeenAt.getTime() < cutoff,
    );
  }

  removeAll(): void {
    for (const id of [...this.devices.keys()]) {
      this.removeDevice(id);
    }
  }

  /** Resolve the device id belonging to a WebSocket (used when a socket closes). */
  findDeviceIdBySocket(ws: WebSocket): string | null {
    for (const [id, device] of this.devices.entries()) {
      if (device.ws === ws) return id;
    }
    return null;
  }

  private sanitizeDevice(device: ConnectedDevice): PublicConnectedDevice {
    const { ws, ...rest } = device;
    void ws;
    return {
      ...rest,
      connectedAt: rest.connectedAt.toISOString(),
      lastSeenAt: rest.lastSeenAt.toISOString(),
      capabilities: [...rest.capabilities],
      streamSettings: { ...rest.streamSettings },
      stats: { ...rest.stats },
    };
  }
}
