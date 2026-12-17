import net from 'node:net';
import {
  getUsableLocalAddresses,
  getAddressCandidates,
} from './network-utils.js';
import { INVITE_PORT } from './protocol.js';

export interface SubnetScanResult {
  ip: string;
  name: string;
  invitePort: number;
}

interface ScanOptions {
  /** Overall timeout budget in ms (default 2500). */
  timeoutMs?: number;
  /** Max in-flight probes (default 48). */
  concurrency?: number;
  /** Port to probe (default 4748 invite server). */
  port?: number;
}

/**
 * Derive /24-style probe targets from local IPv4 interface addresses.
 * Uses the interface netmask when it is available so non-/24 networks are
 * scanned correctly (capped to a sane number of hosts).
 */
export function computeSubnetTargets(): string[] {
  const targets = new Set<string>();
  const candidates = getAddressCandidates().filter(
    (c) => !c.internal && /^\d+\.\d+\.\d+\.\d+$/.test(c.address),
  );

  for (const candidate of candidates) {
    if (candidate.address.startsWith('169.254.')) continue;
    if (candidate.address.startsWith('127.')) continue;
    const mask = candidate.netmask ?? '255.255.255.0';
    const octets = candidate.address.split('.').map(Number);
    const maskOctets = mask.split('.').map(Number);
    if (octets.length !== 4 || maskOctets.length !== 4) continue;

    // Prefix length from netmask
    let prefix = 0;
    for (const octet of maskOctets) {
      if (!Number.isFinite(octet)) continue;
      prefix += (octet & 0xff).toString(2).split('1').length - 1;
    }
    // Cap scan size to /22 (1022 hosts) to avoid taking forever on wide networks.
    const effectivePrefix = Math.max(prefix, 22);
    const hostBits = 32 - effectivePrefix;
    const network = octets.reduce((acc, octet, i) => {
      const maskByte = (0xffffffff << (32 - effectivePrefix)) >>> (24 - i * 8);
      return (acc << 8) | (octet & (maskByte & 0xff));
    }, 0) >>> 0;
    const total = Math.min(2 ** hostBits, 1024);

    for (let offset = 1; offset < total - 1; offset += 1) {
      const host = (network + offset) >>> 0;
      const ip = `${(host >>> 24) & 0xff}.${(host >>> 16) & 0xff}.${(host >>> 8) & 0xff}.${host & 0xff}`;
      targets.add(ip);
    }
  }

  return Array.from(targets);
}

function probeHost(ip: string, port: number, timeoutMs: number): Promise<SubnetScanResult | null> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (result: SubnetScanResult | null) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('timeout', () => finish(null));
    socket.once('error', () => finish(null));
    socket.once('connect', () => {
      // TCP port is open — confirm it's a TetherCam invite server and read its name.
      fetch(`http://${ip}:${port}/api/info`, {
        signal: AbortSignal.timeout(timeoutMs),
      })
        .then(async (response) => {
          if (!response.ok) return finish(null);
          const data = (await response.json()) as {
            app?: string;
            role?: string;
            name?: string;
            model?: string;
          };
          if (data.role !== 'mobile') return finish(null);
          finish({
            ip,
            name: data.name || data.model || `TetherCam Phone (${ip})`,
            invitePort: port,
          });
        })
        .catch(() => finish(null));
    });
    socket.connect(port, ip);
  });
}

/**
 * Actively scans local subnets for the mobile app's invite HTTP server.
 * This is the fallback when mDNS/multicast is blocked by the network.
 */
export async function scanSubnetForPhones(options: ScanOptions = {}): Promise<SubnetScanResult[]> {
  const timeoutMs = options.timeoutMs ?? 2500;
  const concurrency = options.concurrency ?? 48;
  const port = options.port ?? INVITE_PORT;
  const targets = computeSubnetTargets();
  if (targets.length === 0) return [];

  const interval = Math.max(25, Math.floor((timeoutMs * concurrency) / Math.max(1, targets.length)));
  const results: SubnetScanResult[] = [];
  let index = 0;
  const deadline = Date.now() + timeoutMs + interval * 2;

  const worker = async (): Promise<void> => {
    while (Date.now() < deadline) {
      const currentIndex = index;
      index += 1;
      if (currentIndex >= targets.length) return;
      const ip = targets[currentIndex];
      const result = await probeHost(ip, port, Math.min(timeoutMs, 700));
      if (result) results.push(result);
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, targets.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/** Convenience helper used by diagnostics. */
export function describeScanScope(): { localAddresses: string[]; targetCount: number } {
  return {
    localAddresses: getUsableLocalAddresses(),
    targetCount: computeSubnetTargets().length,
  };
}
