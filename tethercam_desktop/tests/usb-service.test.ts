import { describe, expect, it } from 'vitest';
import {
  UsbService,
  isSafeAdbSerial,
  parseAdbDevices,
} from '../electron/server/usb-service.js';

interface RecordedCall {
  args: string[];
}

function makeService(options: {
  fail?: (args: string[]) => boolean;
  devices?: string;
} = {}) {
  const calls: RecordedCall[] = [];
  const service = new UsbService({
    runAdb: async (args: string[]) => {
      calls.push({ args });
      if (options.fail?.(args)) {
        const err = new Error(`adb failed: ${args.join(' ')}`);
        throw err;
      }
      if (args[0] === 'devices') {
        return { stdout: options.devices ?? '', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    },
  });
  return { service, calls };
}

describe('isSafeAdbSerial', () => {
  it('accepts USB and wireless adb serials', () => {
    expect(isSafeAdbSerial('R5CT1234ABC')).toBe(true);
    expect(isSafeAdbSerial('emulator-5554')).toBe(true);
    expect(isSafeAdbSerial('192.168.1.42:5555')).toBe(true);
  });

  it('rejects shell metacharacters, flags, and empty strings', () => {
    expect(isSafeAdbSerial('')).toBe(false);
    expect(isSafeAdbSerial('-s')).toBe(false);
    expect(isSafeAdbSerial('abc;rm -rf /')).toBe(false);
    expect(isSafeAdbSerial('$(whoami)')).toBe(false);
    expect(isSafeAdbSerial('a'.repeat(129))).toBe(false);
  });
});

describe('parseAdbDevices', () => {
  it('parses device states and models from adb devices -l', () => {
    const out = [
      'List of devices attached',
      '* daemon not running; starting now at tcp:5037',
      '* daemon started successfully',
      'R5CT1234ABC            device product:beyond1 model:SM_G973F device:beyond1 transport_id:1',
      'emulator-5554          offline transport_id:2',
      '9A8B7C6D               unauthorized transport_id:3',
      '',
    ].join('\n');
    const devices = parseAdbDevices(out);
    expect(devices).toHaveLength(3);
    expect(devices[0]).toMatchObject({
      id: 'R5CT1234ABC',
      model: 'SM_G973F',
      status: 'device',
      authorized: true,
      state: 'device',
    });
    expect(devices[1]).toMatchObject({ id: 'emulator-5554', state: 'offline', authorized: false });
    expect(devices[2]).toMatchObject({ id: '9A8B7C6D', state: 'unauthorized', authorized: false });
  });

  it('skips lines with unsafe serials', () => {
    const devices = parseAdbDevices('$(bad) device model:X\n');
    expect(devices).toHaveLength(0);
  });
});

describe('UsbService forwarding', () => {
  it('warm-starts adb before listing devices', async () => {
    const { service, calls } = makeService({
      devices: 'List of devices attached\nSERIAL123 device model:Pixel\n',
    });
    const devices = await service.getConnectedDevices();
    expect(calls[0].args).toEqual(['start-server']);
    expect(calls.some((c) => c.args[0] === 'devices')).toBe(true);
    expect(devices).toHaveLength(1);
  });

  it('returns an empty list when adb is not installed', async () => {
    const service = new UsbService({
      runAdb: async () => {
        const err = new Error('not found') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      },
    });
    await expect(service.getConnectedDevices()).resolves.toEqual([]);
    await expect(service.isAdbAvailable()).resolves.toBe(false);
  });

  it('maps the phone port 4747 to the desktop signaling port via reverse', async () => {
    const { service, calls } = makeService();
    const result = await service.enableForwarding('SERIAL123', 4749);
    expect(result).toEqual({ reverse: true, forward: true });
    expect(calls.map((c) => c.args)).toEqual([
      ['-s', 'SERIAL123', 'reverse', 'tcp:4747', 'tcp:4749'],
      ['-s', 'SERIAL123', 'forward', 'tcp:14748', 'tcp:4748'],
    ]);
  });

  it('never forwards over the desktop signaling port', async () => {
    const { service, calls } = makeService();
    await service.enableForwarding('SERIAL123', 4747);
    const forwardArgs = calls.filter((c) => c.args.includes('forward'));
    for (const call of forwardArgs) {
      expect(call.args).not.toContain('tcp:4747');
    }
  });

  it('reports failure when adb reverse fails and skips forward', async () => {
    const { service, calls } = makeService({
      fail: (args) => args.includes('reverse'),
    });
    const result = await service.enableForwarding('SERIAL123', 4747);
    expect(result).toEqual({ reverse: false, forward: false });
    expect(calls.some((c) => c.args.includes('forward'))).toBe(false);
  });

  it('rejects unsafe serials without invoking adb', async () => {
    const { service, calls } = makeService();
    const result = await service.enableForwarding('bad;serial', 4747);
    expect(result).toEqual({ reverse: false, forward: false });
    await service.launchApp('$(id)');
    await service.disableForwarding('../evil');
    expect(calls).toHaveLength(0);
  });

  it('cleans up all rules it created', async () => {
    const { service, calls } = makeService();
    await service.enableForwarding('SERIAL123', 4747);
    calls.length = 0;
    await service.cleanup();
    const argSets = calls.map((c) => c.args.join(' '));
    expect(argSets).toContain('-s SERIAL123 reverse --remove tcp:4747');
    expect(argSets).toContain('-s SERIAL123 forward --remove tcp:14748');
    // Second cleanup is a no-op (state cleared).
    calls.length = 0;
    await service.cleanup();
    expect(calls).toHaveLength(0);
  });

  it('emits a forwarding event with the resolved ports', async () => {
    const { service } = makeService();
    const events: unknown[] = [];
    service.on('forwarding', (event) => events.push(event));
    await service.enableForwarding('SERIAL123', 4750);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      deviceId: 'SERIAL123',
      signalingPort: 4750,
      devicePort: 4747,
      reverse: true,
      forward: true,
    });
  });
});
