import os from 'node:os';
import dgram from 'node:dgram';
import net from 'node:net';

export interface NetworkCandidate {
  interfaceName: string;
  address: string;
  netmask?: string;
  internal?: boolean;
}

const VIRTUAL_INTERFACE_HINTS = [
  'openvpn',
  'tailscale',
  'zerotier',
  'hyper-v',
  'vethernet',
  'virtual',
  'vmware',
  'vbox',
  'virtualbox',
  'docker',
  'br-',
  'veth',
  'loopback',
  'bluetooth',
  'utun',
  'tun',
  'tap',
  'wg',
];

const WIRELESS_HINTS = ['wi-fi', 'wifi', 'wlan', 'wireless', 'wl'];
const WIRED_HINTS = ['ethernet', 'eth', 'en'];

function isPrivateIpv4(ip: string): boolean {
  return (
    /^10\./.test(ip) ||
    /^192\.168\./.test(ip) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
  );
}

export function isUsableLanAddress(ip: string): boolean {
  if (!net.isIPv4(ip)) return false;
  if (ip === '127.0.0.1' || ip === '0.0.0.0') return false;
  if (ip.startsWith('169.254.')) return false;
  return true;
}

/**
 * Returns every IPv4 interface address on the host, including loopback entries
 * (callers that care about LAN reachability should filter with isUsableLanAddress).
 */
export function getAddressCandidates(): NetworkCandidate[] {
  const interfaces = os.networkInterfaces();
  const addresses: NetworkCandidate[] = [];

  for (const name in interfaces) {
    const iface = interfaces[name];
    if (!iface) continue;
    for (const entry of iface) {
      if (entry.family === 'IPv4') {
        addresses.push({
          interfaceName: name,
          address: entry.address,
          netmask: entry.netmask,
          internal: entry.internal,
        });
      }
    }
  }

  return addresses;
}

export function scoreCandidate(candidate: NetworkCandidate): number {
  const iface = candidate.interfaceName.toLowerCase();
  const ip = candidate.address;
  let score = 0;

  if (WIRELESS_HINTS.some((hint) => iface.includes(hint))) score += 80;
  if (WIRED_HINTS.some((hint) => iface === hint || iface.startsWith(hint))) score += 40;
  if (candidate.internal) score -= 200;

  if (VIRTUAL_INTERFACE_HINTS.some((hint) => iface.includes(hint))) {
    score -= 70;
  }

  if (ip === '127.0.0.1' || ip === '::1') score -= 100;
  if (isPrivateIpv4(ip)) score += 30;
  if (/^192\.168\./.test(ip)) score += 10;
  if (/^169\.254\./.test(ip)) score -= 120;

  return score;
}

/**
 * Best-effort detection of the interface OS would use for outbound traffic.
 * Uses a UDP socket connect (no packets are sent) which is cheap and accurate
 * for the default route. Falls back to interface-name heuristics.
 */
export async function detectPrimaryAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(null);
    }, 400);

    socket.on('error', () => {
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(null);
    });

    try {
      socket.connect(9, '10.255.255.255', () => {
        try {
          const address = socket.address().address;
          clearTimeout(timer);
          socket.close();
          resolve(isUsableLanAddress(address) ? address : null);
        } catch {
          clearTimeout(timer);
          resolve(null);
        }
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

export function getPrimaryLocalAddress(): string {
  const candidates = getAddressCandidates();
  if (candidates.length === 0) {
    return '127.0.0.1';
  }

  const usable = candidates.filter((c) => isUsableLanAddress(c.address));
  const pool = usable.length > 0 ? usable : candidates;
  const sorted = [...pool].sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
  return sorted[0].address;
}

export function getConnectionUrl(port = 4747): string {
  return `ws://${getPrimaryLocalAddress()}:${port}`;
}

export function getAllLocalAddresses(): string[] {
  return getAddressCandidates()
    .map((c) => c.address)
    .filter((a) => a !== '127.0.0.1' && a !== '::1');
}

export function getUsableLocalAddresses(): string[] {
  return getAddressCandidates()
    .filter((c) => isUsableLanAddress(c.address))
    .map((c) => c.address);
}

export function formatHostForUrl(host: string): string {
  return net.isIPv6(host) ? `[${host}]` : host;
}
