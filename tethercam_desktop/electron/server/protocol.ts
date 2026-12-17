/**
 * Shared signaling protocol constants, validation and security helpers.
 * Kept dependency-free (Node built-ins only) so it can be unit-tested without
 * Electron.
 */

import { createHmac } from 'node:crypto';

export const APP_NAME = 'TetherCam';
export const APP_VERSION = '2.0.0';
export const PROTOCOL_VERSION = 2;
export const DEFAULT_SIGNALING_PORT = 4747;
export const SIGNALING_PORT_RANGE = 10;
export const INVITE_PORT = 4748;
export const DISCOVERY_SERVICE = '_TetherCam._tcp.local';

export const MAX_SIGNALING_MESSAGE_BYTES = 256 * 1024;
export const MAX_SDP_LENGTH = 180 * 1024;
export const MAX_NAME_LENGTH = 120;
export const MAX_MODEL_LENGTH = 120;
export const MAX_CLIENT_ID_LENGTH = 128;
export const MAX_CANDIDATE_LENGTH = 1024;
export const MAX_TOKEN_LENGTH = 64;

/** TTL for cached SDP offers before they are considered stale. */
export const PENDING_OFFER_TTL_MS = 30_000;
export const MAX_PENDING_OFFERS = 32;

/** WebSocket liveness: ping every interval, drop after missed pong threshold. */
export const WS_PING_INTERVAL_MS = 15_000;
export const WS_MAX_MISSED_PONGS = 3;

/** Per-socket message rate limiting. */
export const WS_MESSAGE_RATE_PER_SEC = 120;
export const WS_MESSAGE_BURST = 240;

/** Per-IP registration throttle. */
export const REGISTRATION_WINDOW_MS = 60_000;
export const MAX_REGISTRATIONS_PER_WINDOW = 20;

export type DevicePlatform = 'android' | 'ios';
export type ConnectionType = 'wifi' | 'usb' | 'hotspot' | 'bluetooth';

export interface StreamSettings {
  resolution: string;
  fps: number;
  bitrate: number;
  codec: string;
  orientation?: string;
}

export interface SignalingMessage {
  type: string;
  [key: string]: unknown;
}

export interface RegisterMessage {
  type: 'register';
  name: string;
  model: string;
  platform: DevicePlatform;
  connectionType: ConnectionType;
  clientId?: string;
  token?: string;
  appVersion?: string;
  protocolVersion?: number;
  capabilities?: string[];
}

export interface ParsedCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export type MediaPipelineCandidate = ParsedCandidate;

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

const PLATFORMS: DevicePlatform[] = ['android', 'ios'];
const CONNECTION_TYPES: ConnectionType[] = ['wifi', 'usb', 'hotspot', 'bluetooth'];
const RESOLUTION_PATTERN = /^(480p|540p|720p|1080p|1440p|4K|2160p)$/i;
const CODECS = ['H.264', 'H265', 'VP8', 'VP9', 'AV1'];

function clampString(value: unknown, maxLength: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLength);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function sanitizeToken(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_TOKEN_LENGTH);
}

/** Constant-time-ish comparison for short pairing tokens. */
export function tokensMatch(expected: string, provided: string): boolean {
  if (!expected) return true;
  if (!provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function sanitizeStreamSettings(value: unknown): StreamSettings | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const resolution = clampString(raw.resolution, 16);
  const codec = clampString(raw.codec, 16, 'H.264');
  const fps = isFiniteNumber(raw.fps) ? Math.round(raw.fps) : NaN;
  const bitrate = isFiniteNumber(raw.bitrate) ? Math.round(raw.bitrate) : NaN;

  if (!RESOLUTION_PATTERN.test(resolution)) return null;
  if (!CODECS.some((c) => c.toLowerCase() === codec.toLowerCase())) return null;
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) return null;
  if (!Number.isFinite(bitrate) || bitrate < 100 || bitrate > 100_000) return null;

  const settings: StreamSettings = { resolution, fps, bitrate, codec };
  const orientation = clampString(raw.orientation, 16);
  if (orientation === 'portrait' || orientation === 'landscape') {
    settings.orientation = orientation;
  }
  return settings;
}

export function parseRegisterMessage(message: SignalingMessage): ValidationResult<RegisterMessage> {
  const name = clampString(message.name, MAX_NAME_LENGTH, 'Unknown Device');
  const model = clampString(message.model, MAX_MODEL_LENGTH, 'Unknown');
  const platformRaw = clampString(message.platform, 16, 'android').toLowerCase();
  const connectionRaw = clampString(message.connectionType, 16, 'wifi').toLowerCase();

  const platform = (PLATFORMS.includes(platformRaw as DevicePlatform) ? platformRaw : 'android') as DevicePlatform;
  const connectionType = (
    CONNECTION_TYPES.includes(connectionRaw as ConnectionType) ? connectionRaw : 'wifi'
  ) as ConnectionType;

  const clientId = clampString(message.clientId, MAX_CLIENT_ID_LENGTH) || undefined;
  const token = sanitizeToken(message.token) || undefined;
  const appVersion = clampString(message.appVersion, 32) || undefined;
  const protocolVersion = isFiniteNumber(message.protocolVersion) ? message.protocolVersion : undefined;
  const capabilities = Array.isArray(message.capabilities)
    ? message.capabilities
        .filter((c): c is string => typeof c === 'string')
        .slice(0, 24)
        .map((c) => c.slice(0, 32))
    : undefined;

  return {
    ok: true,
    value: {
      type: 'register',
      name,
      model,
      platform,
      connectionType,
      clientId,
      token,
      appVersion,
      protocolVersion,
      capabilities,
    },
  };
}

export function parseSdpOffer(
  message: SignalingMessage,
): ValidationResult<{ sdp: string }> {
  const sdp = message.sdp;
  if (typeof sdp !== 'string' || sdp.length < 10) {
    return { ok: false, error: 'sdp must be a non-empty string' };
  }
  if (sdp.length > MAX_SDP_LENGTH) {
    return { ok: false, error: 'sdp exceeds maximum size' };
  }
  if (!sdp.startsWith('v=0')) {
    return { ok: false, error: 'sdp is not a valid session description' };
  }
  return { ok: true, value: { sdp } };
}

export function parseIceCandidate(
  message: SignalingMessage,
): ValidationResult<ParsedCandidate> {
  const raw = message.candidate;
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, error: 'candidate must be an object' };
  }
  const candidateObj = raw as Record<string, unknown>;
  const candidate = candidateObj.candidate;
  if (typeof candidate !== 'string' || candidate.length === 0) {
    return { ok: false, error: 'candidate.candidate must be a non-empty string' };
  }
  if (candidate.length > MAX_CANDIDATE_LENGTH) {
    return { ok: false, error: 'candidate too long' };
  }
  const sdpMid = typeof candidateObj.sdpMid === 'string' ? candidateObj.sdpMid.slice(0, 64) : null;
  const sdpMLineIndex =
    isFiniteNumber(candidateObj.sdpMLineIndex) ? Math.trunc(candidateObj.sdpMLineIndex) : null;
  const usernameFragment =
    typeof candidateObj.usernameFragment === 'string'
      ? candidateObj.usernameFragment.slice(0, 128)
      : null;
  return { ok: true, value: { candidate, sdpMid, sdpMLineIndex, usernameFragment } };
}

export interface DeviceStatusUpdate {
  battery?: number;
  temperature?: number;
  streamSettings?: StreamSettings;
}

export function parseDeviceStatus(message: SignalingMessage): DeviceStatusUpdate {
  const updates: DeviceStatusUpdate = {};

  const rawBattery = message.battery;
  if (isFiniteNumber(rawBattery)) {
    let battery = rawBattery;
    if (battery > 0 && battery <= 1) battery = Math.round(battery * 100);
    updates.battery = Math.max(0, Math.min(100, Math.round(battery)));
  }

  const rawTemp = message.temperature;
  if (isFiniteNumber(rawTemp) && rawTemp > -40 && rawTemp < 150) {
    updates.temperature = Math.round(rawTemp * 10) / 10;
  }

  const settings = sanitizeStreamSettings(message.streamSettings);
  if (settings) updates.streamSettings = settings;

  return updates;
}

export interface StreamStatsPayload {
  latencyMs?: number;
  fps?: number;
  bitrate?: number;
  packetLoss?: number;
  jitterMs?: number;
  resolution?: string;
  codec?: string;
  framesDropped?: number;
}

export function parseStreamStats(message: SignalingMessage): StreamStatsPayload {
  const stats: StreamStatsPayload = {};
  if (isFiniteNumber(message.latencyMs) && message.latencyMs >= 0) stats.latencyMs = message.latencyMs;
  if (isFiniteNumber(message.fps) && message.fps >= 0) stats.fps = message.fps;
  if (isFiniteNumber(message.bitrate) && message.bitrate >= 0) stats.bitrate = message.bitrate;
  if (isFiniteNumber(message.packetLoss) && message.packetLoss >= 0 && message.packetLoss <= 100) {
    stats.packetLoss = message.packetLoss;
  }
  if (isFiniteNumber(message.jitterMs) && message.jitterMs >= 0) stats.jitterMs = message.jitterMs;
  if (isFiniteNumber(message.framesDropped) && message.framesDropped >= 0) {
    stats.framesDropped = message.framesDropped;
  }
  const resolution = clampString(message.resolution, 16);
  if (resolution) stats.resolution = resolution;
  const codec = clampString(message.codec, 16);
  if (codec) stats.codec = codec;
  return stats;
}

/**
 * Returns true when an Origin header is acceptable for a signaling WebSocket.
 *
 * Browsers always send an Origin header for WebSocket handshakes. A random
 * web page visited on a phone or PC on the same LAN could otherwise connect to
 * ws://<desktop>:4747 and drive the camera. Native clients (Flutter, Node)
 * typically omit Origin; Electron renderer uses IPC, not the socket. We allow
 * explicitly local origins (dev server / file / app scheme) and reject any
 * remote web origin.
 */
export function isAllowedWebSocketOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol === 'file:' || parsed.protocol === 'app:') return true;
  const host = parsed.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/** Returns true when a request originates from the local machine. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.replace(/^::ffff:/, '');
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

export function normalizeRemoteAddress(address: string | undefined): string {
  if (!address) return 'unknown';
  return address.replace(/^::ffff:/, '');
}

export function isPrivateNetworkAddress(address: string): boolean {
  const addr = normalizeRemoteAddress(address);
  if (isLoopbackAddress(addr)) return true;
  if (/^10\./.test(addr)) return true;
  if (/^192\.168\./.test(addr)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(addr)) return true;
  if (/^169\.254\./.test(addr)) return true;
  if (addr === '::1' || addr.startsWith('fe80:') || addr.startsWith('fc') || addr.startsWith('fd')) {
    return true;
  }
  return false;
}

export class RateLimiter {
  private tokens: number;
  private lastRefill: number;

  constructor(
    private readonly ratePerSecond: number,
    private readonly burst: number,
  ) {
    this.tokens = burst;
    this.lastRefill = Date.now();
  }

  allow(cost = 1): boolean {
    const now = Date.now();
    const elapsedSec = (now - this.lastRefill) / 1000;
    if (elapsedSec > 0) {
      this.tokens = Math.min(this.burst, this.tokens + elapsedSec * this.ratePerSecond);
      this.lastRefill = now;
    }
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}

export class SlidingWindowCounter {
  private hits: number[] = [];

  constructor(
    private readonly windowMs: number,
    private readonly limit: number,
  ) {}

  hit(): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    while (this.hits.length > 0 && this.hits[0] < cutoff) {
      this.hits.shift();
    }
    if (this.hits.length >= this.limit) return false;
    this.hits.push(now);
    return true;
  }
}

// ---------------------------------------------------------------------------
// ICE / TURN configuration
// ---------------------------------------------------------------------------

export interface IceServerEntry {
  urls: string[];
  username?: string;
  credential?: string;
}

/** TTL for ephemeral TURN credentials derived from `TETHERCAM_TURN_SECRET`. */
export const TURN_CREDENTIAL_TTL_SEC = 3600;

/**
 * Derives short-lived TURN REST-API credentials (RFC draft `coturn`
 * `use-auth-secret`): `username = "<expiry>:<label>"`, and
 * `credential = base64(HMAC-SHA1(secret, username))`. This matches coturn's
 * `static-auth-secret` mode so the shared secret never leaves the desktop.
 */
export function buildTurnCredential(
  secret: string,
  label = 'tethercam',
  nowMs: number = Date.now(),
  ttlSec: number = TURN_CREDENTIAL_TTL_SEC,
): { username: string; credential: string } | null {
  if (typeof secret !== 'string' || secret.length === 0) return null;
  const safeLabel = (label || 'tethercam').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 48) || 'tethercam';
  const expiry = Math.floor(nowMs / 1000) + Math.max(60, Math.floor(ttlSec));
  const username = `${expiry}:${safeLabel}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential };
}

/**
 * Builds the ICE server list shared by the renderer, the media pipeline and
 * the mobile client.
 *
 * - Public STUN is always included as a fallback for routed/hotspot networks
 *   (host candidates still short-circuit it on a LAN).
 * - A TURN relay is appended when `TETHERCAM_TURN_URL` (and optionally
 *   `TETHERCAM_TURN_USERNAME` / `TETHERCAM_TURN_CREDENTIAL`) is set, or when
 *   the caller passes explicit overrides. A TURN server lets phones on a
 *   different subnet/VPN still connect.
 */
export function buildIceServers(options: {
  turnUrl?: string;
  turnUsername?: string;
  turnCredential?: string;
  /** coturn `static-auth-secret`; when set, short-lived credentials are minted. */
  turnSecret?: string;
  /** Identity baked into the ephemeral TURN username (e.g. a device id). */
  turnLabel?: string;
  stunUrls?: string[];
} = {}): IceServerEntry[] {
  const stunUrls =
    options.stunUrls && options.stunUrls.length > 0
      ? options.stunUrls
      : ['stun:stun.l.google.com:19302'];
  const servers: IceServerEntry[] = [];

  const stun = stunUrls.filter((u) => typeof u === 'string' && isAllowedIceUrl(u));
  if (stun.length > 0) servers.push({ urls: stun });

  const turnUrl = options.turnUrl ?? process.env.TETHERCAM_TURN_URL ?? '';
  if (typeof turnUrl === 'string' && turnUrl.trim()) {
    const urls = turnUrl
      .split(',')
      .map((u) => u.trim())
      .filter((u) => u.length > 0 && isAllowedIceUrl(u));
    if (urls.length > 0) {
      const entry: IceServerEntry = { urls };
      const secret = options.turnSecret ?? process.env.TETHERCAM_TURN_SECRET ?? '';
      const ephemeral = secret
        ? buildTurnCredential(secret, options.turnLabel)
        : null;
      if (ephemeral) {
        entry.username = ephemeral.username;
        entry.credential = ephemeral.credential;
      } else {
        const username =
          options.turnUsername ?? process.env.TETHERCAM_TURN_USERNAME ?? '';
        const credential =
          options.turnCredential ?? process.env.TETHERCAM_TURN_CREDENTIAL ?? '';
        if (username) entry.username = username.slice(0, 128);
        if (credential) entry.credential = credential.slice(0, 256);
      }
      servers.push(entry);
    }
  }

  return servers;
}

/** Only `stun:` / `turn:` / `turns:` URLs with no whitespace or control chars. */
export function isAllowedIceUrl(url: string): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (/\s/.test(trimmed)) return false;
  return /^(stun|stuns|turn|turns):[A-Za-z0-9._\-[\]:]+(:\d{1,5})?(\?[A-Za-z0-9._=&-]*)?$/i.test(
    trimmed,
  );
}
