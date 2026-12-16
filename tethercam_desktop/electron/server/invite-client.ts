import net from 'node:net';
import { INVITE_PORT, MAX_TOKEN_LENGTH, sanitizeToken } from './protocol.js';
import { formatHostForUrl } from './network-utils.js';

const REQUEST_TIMEOUT_MS = 5000;

export interface InviteResult {
  ok: boolean;
  error?: string;
  invitePort?: number;
}

/** Validates that a user-supplied host is an IP address or a hostname (no scheme/path). */
export function normalizeHost(input: string): string | null {
  if (typeof input !== 'string') return null;
  let host = input.trim();
  if (!host) return null;
  // Tolerate a pasted ws:// URL or host:port form.
  host = host.replace(/^[a-z]+:\/\//i, '');
  host = host.replace(/\/.*$/, '');
  if (host.startsWith('[') && host.includes(']')) {
    host = host.slice(1, host.indexOf(']'));
  } else if (host.split(':').length === 2) {
    host = host.split(':')[0];
  }
  if (!host || host.length > 253) return null;
  if (/\s/.test(host)) return null;
  // Reject anything that is not an IPv4/IPv6 literal or a plausible hostname.
  if (net.isIP(host) !== 0) return host;
  if (/^[a-zA-Z0-9.-]+$/.test(host) && !host.startsWith('-') && !host.endsWith('-')) {
    return host;
  }
  return null;
}

export function parseInviteHost(raw: string): { host: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let hostPart = trimmed.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
  let port = INVITE_PORT;

  if (hostPart.startsWith('[') && hostPart.includes(']')) {
    const end = hostPart.indexOf(']');
    const rest = hostPart.slice(end + 1);
    hostPart = hostPart.slice(1, end);
    if (rest.startsWith(':')) {
      const parsed = Number(rest.slice(1));
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) port = parsed;
    }
  } else if (hostPart.split(':').length === 2) {
    const [h, p] = hostPart.split(':');
    hostPart = h;
    const parsed = Number(p);
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) port = parsed;
  }

  const host = normalizeHost(hostPart);
  if (!host) return null;
  return { host, port };
}

function buildInviteBase(host: string, port: number): string {
  return `http://${formatHostForUrl(host)}:${port}`;
}

/**
 * Ask a phone on the LAN to connect to this desktop via its invite HTTP server.
 */
export async function invitePhoneViaWifi(
  phoneAddress: string,
  connectionUrl: string,
  pairingToken?: string,
): Promise<InviteResult> {
  const parsed = parseInviteHost(phoneAddress);
  if (!parsed) return { ok: false, error: 'Invalid phone address' };

  const { host, port } = parsed;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const params = new URLSearchParams({ url: connectionUrl });
    if (pairingToken) params.set('token', sanitizeToken(pairingToken).slice(0, MAX_TOKEN_LENGTH));
    const inviteUrl = `${buildInviteBase(host, port)}/api/invite?${params.toString()}`;
    const response = await fetch(inviteUrl, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      return { ok: false, error: body || `HTTP ${response.status}`, invitePort: port };
    }
    return { ok: true, invitePort: port };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message, invitePort: port };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probe whether a phone invite server is reachable (app open on LAN).
 */
export async function probePhone(phoneAddress: string): Promise<boolean> {
  const parsed = parseInviteHost(phoneAddress);
  if (!parsed) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${buildInviteBase(parsed.host, parsed.port)}/api/info`, {
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { role?: string };
    return data.role === 'mobile';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface PhoneProbeResult {
  reachable: boolean;
  name?: string;
  model?: string;
  invitePort?: number;
}

/** Richer probe returning the phone's advertised name/model when available. */
export async function probePhoneDetails(phoneAddress: string): Promise<PhoneProbeResult> {
  const parsed = parseInviteHost(phoneAddress);
  if (!parsed) return { reachable: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${buildInviteBase(parsed.host, parsed.port)}/api/info`, {
      signal: controller.signal,
    });
    if (!response.ok) return { reachable: false };
    const data = (await response.json()) as {
      role?: string;
      name?: string;
      model?: string;
      invitePort?: number;
    };
    if (data.role !== 'mobile') return { reachable: false };
    return {
      reachable: true,
      name: data.name,
      model: data.model,
      invitePort: data.invitePort ?? parsed.port,
    };
  } catch {
    return { reachable: false };
  } finally {
    clearTimeout(timer);
  }
}
