import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';

const execFileAsync = promisify(execFile);

export interface AdbDevice {
  id: string;
  model: string;
  status: string;
  authorized: boolean;
  // Friendly translation of the adb state for UI display.
  state: 'device' | 'unauthorized' | 'offline' | 'bootloader' | 'recovery' | 'unknown';
}

export interface UsbServiceOptions {
  adbPath?: string;
  packageName?: string;
  /** Override for tests; runs `adb` with the given argv (without the binary). */
  runAdb?: (args: string[]) => Promise<{ stdout: string; stderr: string }>;
}

export interface ForwardingResult {
  /** `adb reverse` so the phone's 127.0.0.1:<signalingPort> reaches the desktop. */
  reverse: boolean;
  /** Best-effort `adb forward` so the desktop can reach the phone's invite server. */
  forward: boolean;
}

const DEFAULT_PACKAGE = 'com.tethercam.tethercam_mobile';
const DEFAULT_INVITE_PORT = 4748;
/** Phone-side signaling port. The mobile app always dials 127.0.0.1:4747 over USB. */
const DEVICE_SIGNALING_PORT = 4747;
/** Desktop-local loopback port used to reach the phone invite server over USB. */
const LOCAL_INVITE_PORT = 14748;

/**
 * ADB serials are conservative ASCII. Wireless adb serials look like
 * `192.168.1.5:5555`; USB serials are alphanumeric. Must not start with `-`
 * so adb can never mistake a serial for a flag.
 */
export function isSafeAdbSerial(serial: string): boolean {
  return typeof serial === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(serial);
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port < 65536;
}

function translateState(status: string): AdbDevice['state'] {
  switch (status) {
    case 'device':
      return 'device';
    case 'unauthorized':
      return 'unauthorized';
    case 'offline':
      return 'offline';
    case 'bootloader':
      return 'bootloader';
    case 'recovery':
      return 'recovery';
    default:
      return 'unknown';
  }
}

export function parseAdbDevices(stdout: string): AdbDevice[] {
  const devices: AdbDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('List of devices')) continue;
    if (line.startsWith('*')) continue; // daemon startup notices
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const id = parts[0];
    const status = parts[1];
    if (!isSafeAdbSerial(id)) continue;
    const modelMatch = line.match(/model:(\S+)/);
    const model = modelMatch ? modelMatch[1] : 'Unknown';
    devices.push({
      id,
      model,
      status,
      authorized: status === 'device',
      state: translateState(status),
    });
  }
  return devices;
}

export class UsbService extends EventEmitter {
  private adbPath: string;
  private packageName: string;
  private runAdbImpl: (args: string[]) => Promise<{ stdout: string; stderr: string }>;
  /** Ports we configured per device so we can clean up only our own rules. */
  private reversePorts = new Map<string, Set<number>>();
  private forwardPorts = new Map<string, Set<number>>();

  constructor(options: UsbServiceOptions = {}) {
    super();
    this.adbPath = options.adbPath ?? process.env.ADB_PATH ?? 'adb';
    this.packageName = options.packageName ?? DEFAULT_PACKAGE;
    this.runAdbImpl =
      options.runAdb ??
      ((args) =>
        execFileAsync(this.adbPath, args, { timeout: 15_000, maxBuffer: 1024 * 1024 }).then(
          ({ stdout, stderr }) => ({ stdout: String(stdout), stderr: String(stderr) }),
        ));
  }

  private runAdb(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return this.runAdbImpl(args);
  }

  async isAdbAvailable(): Promise<boolean> {
    try {
      await this.runAdb(['version']);
      return true;
    } catch {
      return false;
    }
  }

  /** Starts the adb daemon if it is not already running. Failures are non-fatal. */
  async startServer(): Promise<boolean> {
    try {
      await this.runAdb(['start-server']);
      return true;
    } catch {
      return false;
    }
  }

  async getConnectedDevices(): Promise<AdbDevice[]> {
    // Ensure the daemon is up before listing. Some adb builds exit 0 but emit
    // nothing while the server cold-starts, so warm it up first (best-effort).
    await this.startServer();
    try {
      const { stdout } = await this.runAdb(['devices', '-l']);
      return parseAdbDevices(stdout);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        // ADB is not installed — not an error condition worth spamming logs about.
        return [];
      }
      this.emit('log', `[UsbService] Error listing devices: ${String(err)}`);
      return [];
    }
  }

  /**
   * `adb reverse tcp:<devicePort> tcp:<hostPort>` makes the phone's
   * `127.0.0.1:<devicePort>` reach `127.0.0.1:<hostPort>` on the desktop.
   */
  private async enableReverse(
    deviceId: string,
    devicePort: number,
    hostPort: number,
  ): Promise<boolean> {
    if (!isValidPort(devicePort) || !isValidPort(hostPort)) return false;
    try {
      await this.runAdb([
        '-s',
        deviceId,
        'reverse',
        `tcp:${devicePort}`,
        `tcp:${hostPort}`,
      ]);
      let ports = this.reversePorts.get(deviceId);
      if (!ports) {
        ports = new Set();
        this.reversePorts.set(deviceId, ports);
      }
      ports.add(devicePort);
      return true;
    } catch (err) {
      this.emit('log', `[UsbService] Error setting up adb reverse tcp:${devicePort}: ${String(err)}`);
      return false;
    }
  }

  private async enableForward(deviceId: string, localPort: number, remotePort: number): Promise<boolean> {
    if (!isValidPort(localPort) || !isValidPort(remotePort)) return false;
    try {
      await this.runAdb(['-s', deviceId, 'forward', `tcp:${localPort}`, `tcp:${remotePort}`]);
      let ports = this.forwardPorts.get(deviceId);
      if (!ports) {
        ports = new Set();
        this.forwardPorts.set(deviceId, ports);
      }
      ports.add(localPort);
      return true;
    } catch (err) {
      this.emit('log', `[UsbService] Error setting up adb forward tcp:${localPort}: ${String(err)}`);
      return false;
    }
  }

  /**
   * Configures USB transport for a device.
   *
   * - `adb reverse tcp:<signalingPort>` lets the phone's `127.0.0.1:<port>`
   *   reach the desktop signaling server (phone -> desktop WebSocket).
   * - `adb forward tcp:<filteredInvitePort>` is a best-effort helper so the
   *   desktop can hit the phone's invite server through localhost. It is
   *   deliberately not on the desktop's own signaling port (which is already
   *   bound by the signaling server).
   */
  async enableForwarding(
    deviceId: string,
    signalingPort: number,
    options: { invitePort?: number; localInvitePort?: number; devicePort?: number } = {},
  ): Promise<ForwardingResult> {
    if (!isSafeAdbSerial(deviceId) || !isValidPort(signalingPort)) {
      return { reverse: false, forward: false };
    }
    // Mobile always dials 127.0.0.1:4747, so map that to the desktop's actual
    // bound signaling port (which can differ if 4747 was occupied).
    const devicePort = options.devicePort ?? DEVICE_SIGNALING_PORT;
    const reverse = await this.enableReverse(deviceId, devicePort, signalingPort);

    let forward = false;
    const invitePort = options.invitePort ?? DEFAULT_INVITE_PORT;
    const localInvitePort = options.localInvitePort ?? LOCAL_INVITE_PORT;
    if (reverse) {
      forward = await this.enableForward(deviceId, localInvitePort, invitePort);
    }
    this.emit('forwarding', { deviceId, signalingPort, devicePort, reverse, forward });
    return { reverse, forward };
  }

  async launchApp(deviceId: string): Promise<boolean> {
    if (!isSafeAdbSerial(deviceId)) return false;
    try {
      await this.runAdb([
        '-s',
        deviceId,
        'shell',
        'monkey',
        '-p',
        this.packageName,
        '-c',
        'android.intent.category.LAUNCHER',
        '1',
      ]);
      return true;
    } catch {
      try {
        await this.runAdb([
          '-s',
          deviceId,
          'shell',
          'am',
          'start',
          '-n',
          `${this.packageName}/.MainActivity`,
        ]);
        return true;
      } catch (err) {
        this.emit('log', `[UsbService] Failed to launch app on ${deviceId}: ${String(err)}`);
        return false;
      }
    }
  }

  async disableForwarding(deviceId: string, devicePort: number = DEVICE_SIGNALING_PORT): Promise<void> {
    if (!isSafeAdbSerial(deviceId)) return;
    try {
      await this.runAdb(['-s', deviceId, 'reverse', '--remove', `tcp:${devicePort}`]);
    } catch {
      // nothing to remove
    }
    const localForwardPorts = this.forwardPorts.get(deviceId) ?? new Set<number>();
    for (const port of localForwardPorts) {
      try {
        await this.runAdb(['-s', deviceId, 'forward', '--remove', `tcp:${port}`]);
      } catch {
        // nothing to remove
      }
    }
    this.reversePorts.get(deviceId)?.delete(devicePort);
    localForwardPorts.clear();
  }

  /** Removes every forward/reverse rule this service created (call on quit). */
  async cleanup(): Promise<void> {
    const deviceIds = new Set([...this.reversePorts.keys(), ...this.forwardPorts.keys()]);
    for (const deviceId of deviceIds) {
      for (const port of [...(this.reversePorts.get(deviceId) ?? [])]) {
        try {
          await this.runAdb(['-s', deviceId, 'reverse', '--remove', `tcp:${port}`]);
        } catch {
          // device may already be unplugged
        }
      }
      for (const port of [...(this.forwardPorts.get(deviceId) ?? [])]) {
        try {
          await this.runAdb(['-s', deviceId, 'forward', '--remove', `tcp:${port}`]);
        } catch {
          // ignore
        }
      }
    }
    this.reversePorts.clear();
    this.forwardPorts.clear();
  }
}
