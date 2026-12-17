import { describe, expect, it } from 'vitest';
import net from 'node:net';
import {
  detectPrimaryAddress,
  formatHostForUrl,
  getAddressCandidates,
  getConnectionUrl,
  getPrimaryLocalAddress,
  getUsableLocalAddresses,
  isUsableLanAddress,
  scoreCandidate,
} from '../electron/server/network-utils';
import { normalizeHost, parseInviteHost } from '../electron/server/invite-client';
import { computeSubnetTargets } from '../electron/server/subnet-scan';
import { DiscoveryService } from '../electron/server/discovery-service';
import { ConnectionManager } from '../electron/server/connection-manager';

describe('network-utils', () => {
  it('filters unusable LAN addresses', () => {
    expect(isUsableLanAddress('192.168.1.20')).toBe(true);
    expect(isUsableLanAddress('10.0.0.5')).toBe(true);
    expect(isUsableLanAddress('172.16.1.1')).toBe(true);
    expect(isUsableLanAddress('127.0.0.1')).toBe(false);
    expect(isUsableLanAddress('169.254.10.2')).toBe(false);
    expect(isUsableLanAddress('::1')).toBe(false);
    expect(isUsableLanAddress('fe80::1')).toBe(false);
    expect(isUsableLanAddress('not-an-ip')).toBe(false);
  });

  it('scores real LAN interfaces above virtual / link-local ones', () => {
    const wifi = scoreCandidate({ interfaceName: 'wlan0', address: '192.168.1.4', netmask: '255.255.255.0' });
    const ethernet = scoreCandidate({ interfaceName: 'eth0', address: '192.168.1.4', netmask: '255.255.255.0' });
    const vpn = scoreCandidate({ interfaceName: 'tailscale0', address: '100.64.0.9', netmask: '255.255.255.255' });
    const docker = scoreCandidate({ interfaceName: 'docker0', address: '172.17.0.1', netmask: '255.255.0.0' });
    const linkLocal = scoreCandidate({ interfaceName: 'en0', address: '169.254.1.1', netmask: '255.255.0.0' });
    const loopback = scoreCandidate({ interfaceName: 'lo', address: '127.0.0.1', internal: true });

    expect(wifi).toBeGreaterThan(vpn);
    expect(wifi).toBeGreaterThan(docker);
    expect(wifi).toBeGreaterThan(linkLocal);
    expect(wifi).toBeGreaterThan(loopback);
    expect(ethernet).toBeGreaterThan(docker);
  });

  it('returns a non-empty primary address and builds a ws URL', () => {
    const primary = getPrimaryLocalAddress();
    expect(primary.length).toBeGreaterThan(0);
    expect(getConnectionUrl(4747)).toBe(`ws://${primary}:4747`);
    expect(getConnectionUrl(5000)).toBe(`ws://${primary}:5000`);
  });

  it('tracks the UDP default-route probe without throwing', async () => {
    const detected = await detectPrimaryAddress();
    expect(detected === null || net.isIPv4(detected)).toBe(true);
  });

  it('lists candidates and usable addresses consistently', () => {
    const candidates = getAddressCandidates();
    expect(Array.isArray(candidates)).toBe(true);
    for (const usable of getUsableLocalAddresses()) {
      expect(isUsableLanAddress(usable)).toBe(true);
    }
  });

  it('brackets IPv6 hosts for URLs', () => {
    expect(formatHostForUrl('192.168.1.2')).toBe('192.168.1.2');
    expect(formatHostForUrl('::1')).toBe('[::1]');
    expect(formatHostForUrl('fe80::1')).toBe('[fe80::1]');
  });
});

describe('invite-client host parsing', () => {
  it('accepts ip, host, host:port, urls, and bracketed IPv6', () => {
    expect(normalizeHost('192.168.1.10')).toBe('192.168.1.10');
    expect(normalizeHost('  ws://192.168.1.10:4747/path ')).toBe('192.168.1.10');
    expect(normalizeHost('phone.local')).toBe('phone.local');
    expect(normalizeHost('-bad-')).toBeNull();
    expect(normalizeHost('has space')).toBeNull();
    expect(normalizeHost('')).toBeNull();
    expect(parseInviteHost('192.168.1.10')).toEqual({ host: '192.168.1.10', port: 4748 });
    expect(parseInviteHost('192.168.1.10:5000')).toEqual({ host: '192.168.1.10', port: 5000 });
    expect(parseInviteHost('[fe80::1]:4748')).toEqual({ host: 'fe80::1', port: 4748 });
    expect(parseInviteHost('[fe80::1]')).toEqual({ host: 'fe80::1', port: 4748 });
    expect(parseInviteHost('')).toBeNull();
    expect(parseInviteHost('http://192.168.1.10:1234/invite')).toEqual({
      host: '192.168.1.10',
      port: 1234,
    });
    // Out-of-range ports fall back to the default invite port.
    expect(parseInviteHost('192.168.1.10:70000')?.port).toBe(4748);
  });
});

describe('subnet scanning', () => {
  it('derives capped probe targets from local interfaces', () => {
    const targets = computeSubnetTargets();
    expect(Array.isArray(targets)).toBe(true);
    expect(targets.length).toBeLessThanOrEqual(4096);
    for (const target of targets) {
      expect(net.isIPv4(target)).toBe(true);
      expect(target.startsWith('169.254.')).toBe(false);
      expect(target.startsWith('127.')).toBe(false);
    }
    expect(new Set(targets).size).toBe(targets.length);
  });
});

describe('DiscoveryService TXT parsing', () => {
  const service = new DiscoveryService();

  it('parses concatenated and split TXT payloads', () => {
    expect(service.parseTxtRecord(Buffer.from('app=TetherCam&role=mobile&port=4748'))).toEqual({
      app: 'TetherCam',
      role: 'mobile',
      port: '4748',
    });
    expect(
      service.parseTxtRecord([Buffer.from('app=TetherCam'), Buffer.from('role=desktop'), Buffer.from('ip=192.168.1.4')]),
    ).toEqual({ app: 'TetherCam', role: 'desktop', ip: '192.168.1.4' });
    expect(service.parseTxtRecord('role=mobile')).toEqual({ role: 'mobile' });
    expect(service.parseTxtRecord(null)).toEqual({});
    expect(service.parseTxtRecord(undefined)).toEqual({});
    expect(service.parseTxtRecord(42)).toEqual({});
  });

  it('ignores malformed entries', () => {
    expect(service.parseTxtRecord('novalue&=missingkey&ok=yes')).toEqual({ ok: 'yes' });
    expect(service.parseTxtRecord([Buffer.from('app=TetherCam'), Buffer.from('broken')])).toEqual({
      app: 'TetherCambroken',
    });
  });

  it('starts and stops cleanly without throwing', () => {
    expect(() => service.start()).not.toThrow();
    service.stop();
    expect(() => service.stop()).not.toThrow();
  });
});

describe('ConnectionManager', () => {
  const fakeSocket = () => ({ readyState: 1, send: () => {}, close: () => {} }) as never;

  it('keeps a stable id when a phone reconnects with the same clientId', () => {
    const manager = new ConnectionManager();
    const connected: string[] = [];
    const reconnected: string[] = [];
    manager.on('device-connected', (d) => connected.push(d.id));
    manager.on('device-reconnected', (d) => reconnected.push(d.id));

    const first = manager.addDevice({
      name: 'Pixel',
      model: 'Pixel 9',
      platform: 'android',
      ip: '192.168.1.20',
      connectionType: 'wifi',
      ws: fakeSocket(),
      clientId: 'phone-abc',
    });
    const second = manager.addDevice({
      name: 'Pixel',
      model: 'Pixel 9',
      platform: 'android',
      ip: '192.168.1.21',
      connectionType: 'usb',
      ws: fakeSocket(),
      clientId: 'phone-abc',
    });

    expect(second.id).toBe(first.id);
    expect(connected).toEqual([first.id]);
    expect(reconnected).toEqual([first.id]);
    expect(manager.getDevices()).toHaveLength(1);
    expect(manager.getDevices()[0].ip).toBe('192.168.1.21');
  });

  it('guards removal against stale sockets', () => {
    const manager = new ConnectionManager();
    const socketA = fakeSocket();
    const socketB = fakeSocket();
    const device = manager.addDevice({
      name: 'Phone',
      model: 'X',
      platform: 'ios',
      ip: '192.168.1.30',
      connectionType: 'wifi',
      ws: socketB,
      clientId: 'ios-1',
    });
    expect(manager.removeDevice(device.id, socketA)).toBe(false);
    expect(manager.getDevices()).toHaveLength(1);
    expect(manager.removeDevice(device.id, socketB)).toBe(true);
    expect(manager.getDevices()).toHaveLength(0);
  });

  it('updates stats and device metadata without exposing sockets', () => {
    const manager = new ConnectionManager();
    const device = manager.addDevice({
      name: 'Phone',
      model: 'X',
      platform: 'android',
      ip: '192.168.1.31',
      connectionType: 'wifi',
      ws: fakeSocket(),
    });
    manager.updateDevice(device.id, { battery: 77, temperature: 33.5 });
    manager.updateStats(device.id, { fps: 30, bitrate: 8000, packetLoss: 1 });
    const [publicDevice] = manager.getDevices();
    expect(publicDevice.battery).toBe(77);
    expect(publicDevice.stats?.fps).toBe(30);
    expect('ws' in publicDevice).toBe(false);
    // Freshly-added device is not stale for any positive idle window, and is
    // stale as soon as the window reaches into the future.
    expect(manager.getStaleDevices(60_000)).toHaveLength(0);
    expect(manager.getStaleDevices(-1)).toHaveLength(1);
  });
});
