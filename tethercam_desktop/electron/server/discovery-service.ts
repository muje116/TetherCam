import mDNS from 'multicast-dns';
import type { Answer, SrvAnswer, TxtAnswer } from 'dns-packet';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import {
  getPrimaryLocalAddress as resolvePrimaryAddress,
  getAddressCandidates,
  getUsableLocalAddresses,
  isUsableLanAddress,
} from './network-utils.js';
import { DISCOVERY_SERVICE, INVITE_PORT, DEFAULT_SIGNALING_PORT } from './protocol.js';
import type { AppLogger } from './logger.js';

export type DiscoveredDeviceRole = 'mobile' | 'desktop' | 'unknown';

export interface DiscoveredDevice {
  name: string;
  ip: string;
  port: number;
  lastSeen: number;
  role: DiscoveredDeviceRole;
  invitePort: number;
  bluetoothAddress?: string;
  source?: 'mdns' | 'subnet' | 'manual';
}

const SERVICE_NAME = DISCOVERY_SERVICE; // '_TetherCam._tcp.local'
const QUERY_INTERVAL_MS = 10_000;
/** Unsolicited announcements help Windows clients/phones that miss passive query replies. */
const ANNOUNCE_INTERVAL_MS = 3_000;
const DEVICE_TTL_MS = 30_000;
const SWEEP_INTERVAL_MS = 25_000;

function normalizeDnsName(name: string): string {
  return name.trim().toLowerCase().replace(/\.$/, '');
}

function sanitizeInstanceLabel(hostname: string): string {
  const cleaned = hostname.replace(/[^a-zA-Z0-9-]/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'tethercam-desktop';
}

export class DiscoveryService extends EventEmitter {
  private mdns: ReturnType<typeof mDNS> | null = null;
  private serviceName = SERVICE_NAME;
  private discoveredDevices: Map<string, DiscoveredDevice> = new Map();
  private queryInterval: ReturnType<typeof setInterval> | null = null;
  private announceInterval: ReturnType<typeof setInterval> | null = null;
  private expiryInterval: ReturnType<typeof setInterval> | null = null;
  private hostname = os.hostname();
  private started = false;
  private logger?: AppLogger;
  
  constructor(logger?: AppLogger) {
    super();
    this.logger = logger;
  }

  private log(message: string): void {
    if (this.logger) this.logger.info(`[Discovery] ${message}`);
    else console.log(`[DiscoveryService] ${message}`);
  }

  private warn(message: string): void {
    if (this.logger) this.logger.warn(`[Discovery] ${message}`);
    else console.warn(`[DiscoveryService] ${message}`);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.log('Starting mDNS discovery and advertisement');

    try {
      this.mdns = mDNS();
    } catch (err) {
      this.warn(`Unable to open mDNS socket: ${err instanceof Error ? err.message : String(err)}`);
      this.mdns = null;
      this.started = false;
      return;
    }

    this.mdns.on('error', (err: Error) => {
      this.warn(`mDNS socket error: ${err.message}`);
    });

    this.mdns.on('warning', (err: Error) => {
      this.warn(`mDNS warning: ${err.message}`);
    });

    this.advertise();

    this.mdns.on('response', (response: mDNS.ResponsePacket) => {
      try {
        this.handleResponse(response);
      } catch (err) {
        this.warn(`Failed to process mDNS response: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    this.queryInterval = setInterval(() => this.query(), QUERY_INTERVAL_MS);
    this.announceInterval = setInterval(() => this.announce(), ANNOUNCE_INTERVAL_MS);
    this.expiryInterval = setInterval(() => this.sweepExpired(), 5000);

    this.query();
    this.announce();
  }

  private advertise(): void {
    if (!this.mdns) return;
    this.mdns.on('query', (query: mDNS.QueryPacket) => {
      const questions = query.questions ?? [];
      const wantsService = questions.some((q) => {
        const name = normalizeDnsName(q.name ?? '');
        return (
          name === normalizeDnsName(this.serviceName) ||
          name === '_services._dns-sd._udp.local' ||
          name.endsWith('._tcp.local') && name.includes('tethercam')
        );
      });
      if (wantsService) this.announce();
    });
  }

  private buildAdvertisementRecords() {
    const instanceName = `${sanitizeInstanceLabel(this.hostname)}.${this.serviceName}`;
    const hostTarget = `${sanitizeInstanceLabel(this.hostname)}.local`;
    const addresses = getUsableLocalAddresses();
    const primaryAddress = resolvePrimaryAddress();

    const records: Answer[] = [
      {
        name: this.serviceName,
        type: 'PTR',
        ttl: 120,
        data: instanceName,
      },
      {
        name: instanceName,
        type: 'SRV',
        ttl: 120,
        data: { port: this.getPort(), target: hostTarget, priority: 0, weight: 0 },
      },
      {
        name: instanceName,
        type: 'TXT',
        ttl: 120,
        data: Buffer.from(`app=TetherCam&role=desktop&port=${this.getPort()}&proto=2`),
      },
      {
        name: hostTarget,
        type: 'A',
        ttl: 120,
        data: primaryAddress,
      },
      {
        name: hostTarget,
        type: 'TXT',
        ttl: 120,
        data: Buffer.from(`app=TetherCam&role=desktop&port=${this.getPort()}`),
      },
    ];

    // Publish every usable LAN address so clients on multi-homed hosts can reach us.
    for (const address of addresses) {
      if (address === primaryAddress) continue;
      records.push({ name: hostTarget, type: 'A', ttl: 120, data: address });
    }

    return records;
  }

  private portOverride: number | null = null;

  /** Lets the signaling server publish the actual bound port (when it fell back). */
  setSignalingPort(port: number): void {
    this.portOverride = port;
  }

  private getPort(): number {
    return this.portOverride ?? DEFAULT_SIGNALING_PORT;
  }

  private announce(): void {
    if (!this.mdns) return;
    const answers = this.buildAdvertisementRecords();
    try {
      this.mdns.respond({ answers }, (err: Error | null) => {
        if (err) this.warn(`Announce failed: ${err.message}`);
      });
    } catch (err) {
      this.warn(`Announce failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private query(): void {
    if (!this.mdns) return;
    try {
      this.mdns.query({
        questions: [{ name: this.serviceName, type: 'PTR' }],
      });
    } catch (err) {
      this.warn(`Query failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private handleResponse(response: mDNS.ResponsePacket): void {
    const answers = [...(response.answers ?? []), ...(response.additionals ?? [])];
    const targetService = normalizeDnsName(this.serviceName);

    const ptrRecords = answers.filter(
      (a): a is Answer & { type: 'PTR'; data: string } =>
        a.type === 'PTR' &&
        normalizeDnsName(a.name) === targetService &&
        typeof a.data === 'string',
    );

    for (const ptr of ptrRecords) {
      const instanceName = ptr.data as string;
      const instanceKey = normalizeDnsName(instanceName);
      const srv = answers.find(
        (a) => a.type === 'SRV' && normalizeDnsName(a.name) === instanceKey,
      ) as SrvAnswer | undefined;
      if (!srv || typeof srv.data !== 'object' || srv.data === null) continue;

      const srvTarget = String((srv.data as { target?: string }).target ?? '');
      const srvPort = Number((srv.data as { port?: number }).port ?? DEFAULT_SIGNALING_PORT);
      const targetKey = normalizeDnsName(srvTarget);

      const aRecords = answers.filter(
        (a): a is Answer & { type: 'A'; data: string } =>
          a.type === 'A' && normalizeDnsName(a.name) === targetKey,
      );
      const txtRecord = (answers.find(
        (a) => a.type === 'TXT' && normalizeDnsName(a.name) === targetKey,
      ) ?? answers.find((a) => a.type === 'TXT' && normalizeDnsName(a.name) === instanceKey)) as
        | TxtAnswer
        | undefined;

      const txt = this.parseTxtRecord(txtRecord?.data);
      const role = this.resolveRole(txt, srvPort);
      const invitePort = Number(txt.port) || (role === 'mobile' ? srvPort : INVITE_PORT);
      const bluetoothAddress = txt.bt || undefined;

      const ipList = aRecords
        .map((a) => (typeof a.data === 'string' ? a.data : ''))
        .filter((ip) => ip && isUsableLanAddress(ip));
      if (ipList.length === 0) continue;

      // Prefer an explicit TXT ip if present and usable.
      const advertisedIp = txt.ip && isUsableLanAddress(txt.ip) ? txt.ip : null;
      const ip = advertisedIp ?? ipList[0];

      const device: DiscoveredDevice = {
        name: (typeof instanceName === 'string' ? instanceName.split('.')[0] : 'Unknown'),
        ip,
        port: srvPort,
        lastSeen: Date.now(),
        role,
        invitePort,
        bluetoothAddress,
        source: 'mdns',
      };

      this.considerDevice(device);
    }
  }

  private considerDevice(device: DiscoveredDevice): void {
    if (this.isSelfDesktop(device)) return;
    if (device.role === 'desktop') return;
    const id = `${device.ip}:${device.invitePort}`;
    const existing = this.discoveredDevices.get(id);
    if (!existing) {
      this.discoveredDevices.set(id, device);
      this.emit('device-discovered', device);
      return;
    }
    const merged: DiscoveredDevice = {
      ...existing,
      ...device,
      // keep original source so we don't downgrade mdns to subnet
      source: existing.source === 'mdns' ? existing.source : device.source ?? existing.source,
      lastSeen: Date.now(),
    };
    const changed =
      merged.name !== existing.name ||
      merged.port !== existing.port ||
      merged.invitePort !== existing.invitePort ||
      merged.bluetoothAddress !== existing.bluetoothAddress;
    this.discoveredDevices.set(id, merged);
    if (changed) this.emit('device-updated', merged);
  }

  /** Ingests a device found by another discovery path (e.g. subnet sweep). */
  reportDevice(device: DiscoveredDevice): void {
    this.considerDevice(device);
  }

  parseTxtRecord(data: unknown): Record<string, string> {
    if (data == null) return {};
    const chunks: string[] = [];

    if (typeof data === 'string') {
      chunks.push(data);
    } else if (Buffer.isBuffer(data)) {
      chunks.push(data.toString('utf8'));
    } else if (Array.isArray(data)) {
      // Standard mDNS TXT is an array of separate key=value buffers.
      const entries = data.map((entry) =>
        Buffer.isBuffer(entry) ? entry.toString('utf8') : String(entry),
      );
      const looksLikeSeparateEntries = entries.length > 1 && entries.every((e) => e.includes('='));
      if (looksLikeSeparateEntries) {
        chunks.push(...entries);
      } else {
        chunks.push(entries.join(''));
      }
    }

    const params: Record<string, string> = {};
    for (const chunk of chunks) {
      for (const part of chunk.split('&')) {
        const eq = part.indexOf('=');
        if (eq > 0) {
          const key = part.slice(0, eq).trim();
          const value = part.slice(eq + 1).trim();
          if (key) params[key] = value;
        }
      }
    }
    return params;
  }

  private resolveRole(txt: Record<string, string>, port: number): DiscoveredDeviceRole {
    const role = (txt.role ?? '').toLowerCase();
    if (role === 'mobile') return 'mobile';
    if (role === 'desktop') return 'desktop';
    if (port === INVITE_PORT) return 'mobile';
    if (port === this.getPort()) return 'desktop';
    return 'unknown';
  }

  private isSelfDesktop(device: DiscoveredDevice): boolean {
    const localIps = new Set(getAddressCandidates().map((c) => c.address));
    const localNames = new Set([os.hostname().toLowerCase(), sanitizeInstanceLabel(os.hostname()).toLowerCase()]);
    if (device.role === 'desktop' && localIps.has(device.ip)) return true;
    return localNames.has(device.name.toLowerCase()) && localIps.has(device.ip);
  }

  private sweepExpired(): void {
    const now = Date.now();
    let removed = false;
    for (const [id, device] of this.discoveredDevices.entries()) {
      if (now - device.lastSeen > DEVICE_TTL_MS) {
        this.discoveredDevices.delete(id);
        removed = true;
        this.emit('device-lost', id);
      }
    }
    if (removed) this.emit('devices-changed', this.getDiscoveredDevices());
  }

  triggerScan(): void {
    if (!this.started) return;
    this.query();
    this.announce();
  }

  getDiscoveredDevices(): DiscoveredDevice[] {
    this.sweepExpiredQuiet();
    return Array.from(this.discoveredDevices.values());
  }

  private sweepExpiredQuiet(): void {
    const now = Date.now();
    for (const [id, device] of this.discoveredDevices.entries()) {
      if (now - device.lastSeen > DEVICE_TTL_MS) {
        this.discoveredDevices.delete(id);
        this.emit('device-lost', id);
      }
    }
  }

  isRunning(): boolean {
    return this.started;
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.queryInterval) {
      clearInterval(this.queryInterval);
      this.queryInterval = null;
    }
    if (this.announceInterval) {
      clearInterval(this.announceInterval);
      this.announceInterval = null;
    }
    if (this.expiryInterval) {
      clearInterval(this.expiryInterval);
      this.expiryInterval = null;
    }
    try {
      this.mdns?.destroy();
    } catch {
      // ignore
    }
    this.mdns = null;
  }
}

export { SWEEP_INTERVAL_MS };
