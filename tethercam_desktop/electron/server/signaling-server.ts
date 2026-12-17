import express from 'express';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { ConnectionManager, type PublicConnectedDevice } from './connection-manager.js';
import {
  getPrimaryLocalAddress as resolvePrimaryAddress,
  getAllLocalAddresses as resolveAllAddresses,
  getUsableLocalAddresses,
} from './network-utils.js';
import {
  APP_NAME,
  APP_VERSION,
  PROTOCOL_VERSION,
  DEFAULT_SIGNALING_PORT,
  SIGNALING_PORT_RANGE,
  MAX_SIGNALING_MESSAGE_BYTES,
  MAX_PENDING_OFFERS,
  PENDING_OFFER_TTL_MS,
  WS_PING_INTERVAL_MS,
  WS_MAX_MISSED_PONGS,
  WS_MESSAGE_RATE_PER_SEC,
  WS_MESSAGE_BURST,
  REGISTRATION_WINDOW_MS,
  MAX_REGISTRATIONS_PER_WINDOW,
  type SignalingMessage,
  isAllowedWebSocketOrigin,
  isLoopbackAddress,
  normalizeRemoteAddress,
  parseRegisterMessage,
  parseSdpOffer,
  parseIceCandidate,
  parseDeviceStatus,
  parseStreamStats,
  sanitizeToken,
  tokensMatch,
  buildIceServers,
  type IceServerEntry,
  RateLimiter,
  SlidingWindowCounter,
} from './protocol.js';
import type { AppLogger } from './logger.js';

let _dirname = '';
try {
  _dirname = __dirname;
} catch {
  _dirname = path.dirname(fileURLToPath(import.meta.url));
}

export interface SignalingServerOptions {
  port?: number;
  portRange?: number;
  /** Returns the active pairing token (empty string disables pairing). */
  getPairingToken?: () => string;
  logger?: AppLogger;
  /** Disable origin filtering (only for automated tests). */
  allowAnyOrigin?: boolean;
  /** ICE servers advertised to clients (defaults to buildIceServers()). */
  iceServers?: IceServerEntry[];
}

interface PendingOffer {
  sdp: string;
  clientIp: string;
  timestamp: number;
}

interface SocketState {
  deviceId: string | null;
  clientId: string | null;
  limiter: RateLimiter;
  missedPongs: number;
  closed: boolean;
}

interface AuthAttempt {
  counter: SlidingWindowCounter;
  lastSeen: number;
}

export class SignalingServer extends EventEmitter {
  private app: express.Application;
  private server: http.Server;
  private wss: WebSocketServer;
  private port: number;
  private requestedPort: number;
  private portRange: number;
  private connectionManager: ConnectionManager;
  private logger?: AppLogger;
  private getPairingToken: () => string;
  private allowAnyOrigin: boolean;
  private iceServers: IceServerEntry[];
  private pendingOffers: Map<string, PendingOffer> = new Map();
  private socketStates: Map<WebSocket, SocketState> = new Map();
  private authAttempts: Map<string, AuthAttempt> = new Map();
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private offerSweepInterval: ReturnType<typeof setInterval> | null = null;
  private started = false;

  constructor(port: number, connectionManager: ConnectionManager, options: SignalingServerOptions = {}) {
    super();
    this.requestedPort = port;
    this.port = port;
    this.portRange = options.portRange ?? SIGNALING_PORT_RANGE;
    this.connectionManager = connectionManager;
    this.logger = options.logger;
    this.getPairingToken = options.getPairingToken ?? (() => '');
    this.allowAnyOrigin = options.allowAnyOrigin ?? false;
    this.iceServers = options.iceServers ?? buildIceServers();

    this.app = express();
    this.app.disable('x-powered-by');
    this.app.use(express.json({ limit: '128kb' }));

    this.server = http.createServer(this.app);
    this.wss = new WebSocketServer({
      server: this.server,
      maxPayload: MAX_SIGNALING_MESSAGE_BYTES,
      perMessageDeflate: false,
      clientTracking: true,
    });

    this.setupHttpRoutes();
    this.setupStaticRoutes();
    this.setupWebSocket();
  }

  private log(message: string): void {
    if (this.logger) this.logger.info(message);
    else console.log(`[SignalingServer] ${message}`);
    this.emit('log', `[SignalingServer] ${message}`);
  }

  private warn(message: string): void {
    if (this.logger) this.logger.warn(message);
    else console.warn(`[SignalingServer] ${message}`);
    this.emit('log', `[SignalingServer] ${message}`);
  }

  /**
   * ICE servers to hand to clients; safe to copy for JSON responses.
   *
   * When `TETHERCAM_TURN_SECRET` is configured, TURN credentials are minted
   * per client with an hour-long expiry (the `label` distinguishes clients in
   * coturn logs). Without a secret, static credentials are returned as-is.
   */
  getIceServers(label?: string): IceServerEntry[] {
    const hasTurn = this.iceServers.some((server) =>
      server.urls.some((url) => /^turns?:/i.test(url)),
    );
    if (hasTurn && process.env.TETHERCAM_TURN_SECRET) {
      return buildIceServers({
        turnUrl: this.iceServers
          .flatMap((server) => server.urls)
          .filter((url) => /^turns?:/i.test(url))
          .join(','),
        turnSecret: process.env.TETHERCAM_TURN_SECRET,
        turnLabel: label,
      });
    }
    return this.iceServers.map((server) => ({
      urls: [...server.urls],
      ...(server.username ? { username: server.username } : {}),
      ...(server.credential ? { credential: server.credential } : {}),
    }));
  }

  private get activePairingToken(): string {
    return sanitizeToken(this.getPairingToken());
  }

  private get pairingRequired(): boolean {
    return this.activePairingToken.length > 0;
  }

  /**
   * REST API endpoints. Control endpoints require a loopback caller or the
   * pairing token so a web page on the LAN cannot drive connected phones.
   */
  private setupHttpRoutes(): void {
    this.app.use((_req, res, next) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      next();
    });

    this.app.get('/api/info', (_req, res) => {
      res.json({
        app: APP_NAME,
        version: APP_VERSION,
        protocolVersion: PROTOCOL_VERSION,
        platform: process.platform,
        hostname: os.hostname(),
        port: this.port,
        pairingRequired: this.pairingRequired,
        capabilities: ['webrtc', 'h264', 'opus', 'torch', 'zoom', 'reconnect', 'stats'],
        // Public endpoint: STUN only. TURN credentials are handed to clients
        // over the authenticated/WebSocket channels below.
        iceServers: this.getIceServers().filter((server) =>
          server.urls.every((url) => /^stuns?:/i.test(url)),
        ),
      });
    });

    this.app.get('/api/health', (_req, res) => {
      res.json({
        status: 'ok',
        uptimeSec: Math.round(process.uptime()),
        connectedDevices: this.connectionManager.getDevices().length,
      });
    });

    this.app.get('/api/devices', (req, res) => {
      if (!this.isApiAuthorized(req)) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      res.json(this.connectionManager.getDevices());
    });

    this.app.post('/api/devices/:deviceId/command', (req, res) => {
      if (!this.isApiAuthorized(req)) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const { deviceId } = req.params;
      const { command, payload } = req.body ?? {};
      if (typeof command !== 'string' || command.trim().length === 0 || command.length > 64) {
        res.status(400).json({ error: 'command must be a non-empty string' });
        return;
      }
      const success = this.connectionManager.sendCommand(deviceId, command, payload);
      if (success) res.json({ status: 'ok' });
      else res.status(404).json({ error: 'Device not found or not connected' });
    });

    this.app.delete('/api/devices/:deviceId', (req, res) => {
      if (!this.isApiAuthorized(req)) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      this.connectionManager.disconnectDevice(req.params.deviceId);
      res.json({ status: 'ok' });
    });

    this.app.get('/api/connection-info', (req, res) => {
      if (!this.isApiAuthorized(req)) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const addresses = this.getLocalAddresses();
      const primaryAddress = this.getPrimaryLocalAddress();
      res.json({
        addresses,
        port: this.port,
        url: `ws://${primaryAddress}:${this.port}`,
        pairingRequired: this.pairingRequired,
        iceServers: this.getIceServers(),
      });
    });
  }

  private isApiAuthorized(req: express.Request): boolean {
    const remote = normalizeRemoteAddress(req.socket.remoteAddress);
    if (isLoopbackAddress(remote)) return true;
    if (!this.pairingRequired) return false;
    const headerToken = req.header('x-tethercam-token') ?? '';
    return tokensMatch(this.activePairingToken, sanitizeToken(headerToken));
  }

  /** Serve static built files from the /dist folder. */
  private setupStaticRoutes(): void {
    const distPath = path.join(_dirname, '../../dist');
    if (!fs.existsSync(distPath)) {
      this.warn(`Static dist directory not found at ${distPath}`);
    }
    this.app.use(express.static(distPath, { index: false, fallthrough: true }));

    // SPA fallback — serve index.html for any non-API route
    this.app.use((req, res, next) => {
      if (req.path.startsWith('/api')) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const indexPath = path.join(distPath, 'index.html');
      if (!fs.existsSync(indexPath)) {
        res.status(404).send('TetherCam UI is not built. Run `npm run build`.');
        return;
      }
      res.sendFile(indexPath, (err) => {
        if (err) next();
      });
    });
  }

  /** WebSocket handler for real-time signaling and control. */
  private setupWebSocket(): void {
    this.wss.on('connection', (ws: WebSocket, req) => {
      if (!this.allowAnyOrigin && !isAllowedWebSocketOrigin(req.headers.origin)) {
        this.warn(`Rejected WebSocket with disallowed origin: ${req.headers.origin}`);
        ws.close(1008, 'Origin not allowed');
        return;
      }

      const clientIp = normalizeRemoteAddress(req.socket.remoteAddress);
      const state: SocketState = {
        deviceId: null,
        clientId: null,
        limiter: new RateLimiter(WS_MESSAGE_RATE_PER_SEC, WS_MESSAGE_BURST),
        missedPongs: 0,
        closed: false,
      };
      this.socketStates.set(ws, state);
      this.log(`WebSocket connection from ${clientIp}`);

      ws.on('pong', () => {
        const s = this.socketStates.get(ws);
        if (s) s.missedPongs = 0;
      });

      ws.on('message', (data) => {
        if (state.closed) return;
        if (!state.limiter.allow()) {
          this.warn(`Rate limit exceeded for ${clientIp}, closing socket`);
          ws.close(1008, 'Rate limit exceeded');
          return;
        }
        try {
          const parsed = JSON.parse(data.toString());
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error('Message must be a JSON object');
          }
          const message = parsed as SignalingMessage;
          if (typeof message.type !== 'string' || message.type.length > 64) {
            throw new Error('Message type is required');
          }
          this.handleMessage(ws, message, clientIp, state);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          this.warn(`Invalid message from ${clientIp}: ${reason}`);
          this.sendSafe(ws, { type: 'error', message: 'Invalid message' });
        }
      });

      ws.on('close', () => {
        state.closed = true;
        this.socketStates.delete(ws);
        const deviceId = state.deviceId ?? this.connectionManager.findDeviceIdBySocket(ws);
        if (deviceId) {
          this.pendingOffers.delete(deviceId);
          const removed = this.connectionManager.removeDevice(deviceId, ws);
          if (removed) {
            this.pendingOffers.delete(deviceId);
          }
        }
        this.log(`WebSocket disconnected: ${clientIp}`);
      });

      ws.on('error', (err) => {
        state.closed = true;
        this.warn(`WebSocket error from ${clientIp}: ${err.message}`);
      });

      this.sendSafe(ws, {
        type: 'server-info',
        hostname: os.hostname(),
        platform: process.platform,
        version: APP_VERSION,
        protocolVersion: PROTOCOL_VERSION,
        pairingRequired: this.pairingRequired,
        port: this.port,
        iceServers: this.getIceServers(clientIp.replace(/[^A-Za-z0-9._-]/g, '') || undefined),
      });
    });
  }

  private sendSafe(ws: WebSocket, payload: Record<string, unknown>): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private startLivenessLoop(): void {
    if (this.pingInterval) return;
    this.pingInterval = setInterval(() => {
      for (const ws of this.wss.clients) {
        const state = this.socketStates.get(ws);
        if (!state) continue;
        if (state.missedPongs >= WS_MAX_MISSED_PONGS) {
          this.warn('Terminating unresponsive WebSocket client');
          ws.terminate();
          continue;
        }
        state.missedPongs += 1;
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.ping();
          } catch {
            // ignore
          }
        }
      }
      // Drop device records whose transport died silently.
      for (const device of this.connectionManager.getStaleDevices(WS_PING_INTERVAL_MS * (WS_MAX_MISSED_PONGS + 2))) {
        if (!device.ws || device.ws.readyState !== WebSocket.OPEN) {
          this.connectionManager.removeDevice(device.id, device.ws ?? undefined);
        }
      }
    }, WS_PING_INTERVAL_MS);

    this.offerSweepInterval = setInterval(() => {
      const cutoff = Date.now() - PENDING_OFFER_TTL_MS;
      for (const [deviceId, offer] of this.pendingOffers.entries()) {
        if (offer.timestamp < cutoff) this.pendingOffers.delete(deviceId);
      }
      const cutoffAuth = Date.now() - REGISTRATION_WINDOW_MS * 2;
      for (const [ip, attempt] of this.authAttempts.entries()) {
        if (cutoffAuth > 0 && attempt.lastSeen < cutoffAuth) {
          this.authAttempts.delete(ip);
        }
      }
    }, 10_000);
  }

  private handleMessage(
    ws: WebSocket,
    message: SignalingMessage,
    clientIp: string,
    state: SocketState,
  ): void {
    switch (message.type) {
      case 'ping': {
        this.sendSafe(ws, { type: 'pong', timestamp: Date.now() });
        break;
      }

      case 'register': {
        const parsed = parseRegisterMessage(message);
        if (!parsed.ok || !parsed.value) {
          this.sendSafe(ws, { type: 'error', message: parsed.error ?? 'Invalid register' });
          return;
        }
        if (!this.checkRegistrationQuota(clientIp, ws)) return;

        if (this.pairingRequired && !tokensMatch(this.activePairingToken, parsed.value.token ?? '')) {
          this.warn(`Rejected registration from ${clientIp}: invalid pairing token`);
          this.sendSafe(ws, {
            type: 'error',
            message: 'Pairing token required',
            code: 'pairing-required',
          });
          ws.close(4003, 'Pairing token required');
          return;
        }

        const device = this.connectionManager.addDevice({
          name: parsed.value.name,
          model: parsed.value.model,
          platform: parsed.value.platform,
          ip: clientIp,
          connectionType: parsed.value.connectionType,
          ws,
          clientId: parsed.value.clientId,
          appVersion: parsed.value.appVersion,
          protocolVersion: parsed.value.protocolVersion,
          capabilities: parsed.value.capabilities,
        });
        state.deviceId = device.id;
        state.clientId = device.clientId ?? null;

        this.sendSafe(ws, {
          type: 'registered',
          deviceId: device.id,
          message: 'Device registered successfully',
          protocolVersion: PROTOCOL_VERSION,
          serverTime: Date.now(),
          heartbeatIntervalMs: WS_PING_INTERVAL_MS,
        });
        this.log(`Registered device '${device.name}' from ${clientIp} (${device.id})`);

        // Kick off streaming immediately after registration.
        setTimeout(() => {
          if (!this.connectionManager.hasDevice(device.id)) return;
          this.connectionManager.sendCommand(device.id, 'request-stream', {});
        }, 250);
        break;
      }

      case 'sdp-offer': {
        const deviceId = this.resolveDeviceId(ws, state, message);
        if (!deviceId) {
          this.sendSafe(ws, { type: 'error', message: 'Device not registered' });
          return;
        }
        const parsed = parseSdpOffer(message);
        if (!parsed.ok || !parsed.value) {
          this.warn(`Rejected SDP offer from ${clientIp}: ${parsed.error}`);
          this.sendSafe(ws, { type: 'error', message: parsed.error ?? 'Invalid SDP offer' });
          return;
        }
        const hasOffer = this.pendingOffers.has(deviceId);
        if (hasOffer && this.pendingOffers.size >= MAX_PENDING_OFFERS) {
          // Evict the oldest offer.
          let oldestId: string | null = null;
          let oldestTime = Infinity;
          for (const [id, offer] of this.pendingOffers.entries()) {
            if (offer.timestamp < oldestTime) {
              oldestTime = offer.timestamp;
              oldestId = id;
            }
          }
          if (oldestId) this.pendingOffers.delete(oldestId);
        }
        this.pendingOffers.set(deviceId, {
          sdp: parsed.value.sdp,
          clientIp,
          timestamp: Date.now(),
        });
        this.connectionManager.touchDevice(deviceId);
        this.emit('sdp-offer', {
          deviceId,
          sdp: parsed.value.sdp,
          clientIp,
        });
        break;
      }

      case 'ice-candidate': {
        const deviceId = this.resolveDeviceId(ws, state, message);
        if (!deviceId) {
          this.sendSafe(ws, { type: 'error', message: 'Device not registered' });
          return;
        }
        const parsed = parseIceCandidate(message);
        if (!parsed.ok || !parsed.value) {
          this.warn(`Rejected ICE candidate from ${clientIp}: ${parsed.error}`);
          return;
        }
        this.connectionManager.touchDevice(deviceId);
        this.emit('ice-candidate', {
          deviceId,
          candidate: parsed.value,
          clientIp,
        });
        break;
      }

      case 'device-status': {
        const deviceId = this.resolveDeviceId(ws, state, message);
        if (!deviceId) return;
        const updates = parseDeviceStatus(message);
        if (Object.keys(updates).length > 0) {
          this.connectionManager.updateDevice(deviceId, updates);
        }
        this.connectionManager.touchDevice(deviceId);
        break;
      }

      case 'stream-stats': {
        const deviceId = this.resolveDeviceId(ws, state, message);
        if (!deviceId) return;
        const stats = parseStreamStats(message);
        this.connectionManager.updateStats(deviceId, stats);
        break;
      }

      case 'heartbeat':
      case 'device-heartbeat': {
        const deviceId = this.resolveDeviceId(ws, state, message);
        if (deviceId) this.connectionManager.touchDevice(deviceId);
        this.sendSafe(ws, { type: 'heartbeat-ack', timestamp: Date.now() });
        break;
      }

      case 'disconnect': {
        const deviceId = this.resolveDeviceId(ws, state, message);
        if (deviceId) this.connectionManager.removeDevice(deviceId, ws);
        this.sendSafe(ws, { type: 'disconnected' });
        break;
      }

      default:
        this.warn(`Unknown message type: ${String(message.type)}`);
        this.sendSafe(ws, { type: 'error', message: `Unknown message type: ${String(message.type)}` });
    }
  }

  /**
   * Resolves the authenticated device for a socket. Client-supplied deviceId
   * values are only honoured when they match the socket's registered device.
   */
  private resolveDeviceId(
    ws: WebSocket,
    state: SocketState,
    message: SignalingMessage,
  ): string | null {
    const claimed = typeof message.deviceId === 'string' ? message.deviceId : null;
    if (state.deviceId) {
      if (claimed && claimed !== state.deviceId && !this.connectionManager.hasDevice(claimed)) {
        // Client supplied a stale or unknown id (e.g. before reconnect); ignore the claim.
        message.deviceId = state.deviceId;
        return state.deviceId;
      }
      if (claimed && claimed !== state.deviceId) {
        return null;
      }
      return state.deviceId;
    }
    if (claimed && this.connectionManager.hasDevice(claimed)) return claimed;
    const found = this.connectionManager.findDeviceIdBySocket(ws);
    return found;
  }

  private checkRegistrationQuota(clientIp: string, ws: WebSocket): boolean {
    let attempt = this.authAttempts.get(clientIp);
    if (!attempt) {
      attempt = {
        counter: new SlidingWindowCounter(REGISTRATION_WINDOW_MS, MAX_REGISTRATIONS_PER_WINDOW),
        lastSeen: Date.now(),
      };
      this.authAttempts.set(clientIp, attempt);
    }
    attempt.lastSeen = Date.now();
    if (!attempt.counter.hit()) {
      this.warn(`Registration throttle triggered for ${clientIp}`);
      this.sendSafe(ws, { type: 'error', message: 'Too many registration attempts' });
      ws.close(1008, 'Too many registration attempts');
      return false;
    }
    return true;
  }

  /** Start listening on the configured port, trying a small range on EADDRINUSE. */
  async start(): Promise<void> {
    const attempts = Math.max(1, this.portRange);
    let lastError: Error | null = null;

    for (let i = 0; i < attempts; i += 1) {
      // Port 0 asks the OS for an ephemeral port (used by tests / ad-hoc runs).
      const candidatePort = this.requestedPort === 0 ? 0 : this.requestedPort + i;
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (err: Error) => {
            this.server.off('listening', onListening);
            reject(err);
          };
          const onListening = () => {
            this.server.off('error', onError);
            resolve();
          };
          this.server.once('error', onError);
          this.server.once('listening', onListening);
          this.server.listen(candidatePort, '0.0.0.0');
        });
        const address = this.server.address();
        this.port = typeof address === 'object' && address ? address.port : candidatePort;
        this.started = true;
        this.startLivenessLoop();
        this.log(`HTTP + WebSocket server listening on 0.0.0.0:${this.port}`);
        if (candidatePort !== this.requestedPort) {
          this.warn(`Port ${this.requestedPort} was busy, using ${candidatePort}`);
        }
        return;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EADDRINUSE') break;
      }
    }

    throw lastError ?? new Error('Failed to start signaling server');
  }

  /** Stop the server and release sockets. */
  stop(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.offerSweepInterval) {
      clearInterval(this.offerSweepInterval);
      this.offerSweepInterval = null;
    }
    for (const client of this.wss.clients) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    this.wss.close();
    this.server.close();
    this.started = false;
    this.log('Server stopped');
  }

  getPort(): number {
    return this.port;
  }

  isRunning(): boolean {
    return this.started;
  }

  getLocalAddresses(): string[] {
    return resolveAllAddresses();
  }

  getPrimaryLocalAddress(): string {
    return resolvePrimaryAddress();
  }

  getUsableAddresses(): string[] {
    return getUsableLocalAddresses();
  }

  getPairedDeviceCount(): number {
    return this.wss.clients.size;
  }

  /** Returns a cached SDP offer (used by late-mounting renderers). */
  getPendingOffer(deviceId: string): { sdp: string; clientIp: string } | null {
    const offer = this.pendingOffers.get(deviceId);
    if (!offer) return null;
    if (Date.now() - offer.timestamp > PENDING_OFFER_TTL_MS) {
      this.pendingOffers.delete(deviceId);
      return null;
    }
    return { sdp: offer.sdp, clientIp: offer.clientIp };
  }

  clearPendingOffer(deviceId: string): void {
    this.pendingOffers.delete(deviceId);
  }

  getConnectedDevices(): PublicConnectedDevice[] {
    return this.connectionManager.getDevices();
  }
}

export { DEFAULT_SIGNALING_PORT };
