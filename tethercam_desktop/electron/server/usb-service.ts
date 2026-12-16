import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';

const execFileAsync = promisify(execFile);

export interface AdbDevice {
  id: string;
  model: string;
  status: string;
  authorized: boolean;
}

export interface UsbServiceOptions {
  adbPath?: string;
  packageName?: string;
}

const DEFAULT_PACKAGE = 'com.tethercam.tethercam_mobile';

/** ADB serials are conservative ASCII (no spaces/shell metacharacters). */
export function isSafeAdbSerial(serial: string): boolean {
  return /^[A-Za-z0-9._:-]{1,128}$/.test(serial);
}

function parseAdbDevices(stdout: string): AdbDevice[] {
  const lines = stdout.split(/\r?\n/);
  const devices: AdbDevice[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('List of devices')) continue;
    if (line.startsWith('*')) continue; // daemon startup notices
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const id = parts[0];
    const status = parts[1];
    const modelMatch = line.match(/model:(\S+)/);
    const model = modelMatch ? modelMatch[1] : 'Unknown';
    devices.push({
      id,
      model,
      status,
      authorized: status === 'device',
    });
  }
  return devices;
}

export class UsbService extends EventEmitter {
  private adbPath: string;
  private packageName: string;

  constructor(options: UsbServiceOptions = {}) {
    super();
    this.adbPath = options.adbPath ?? process.env.ADB_PATH ?? 'adb';
    this.packageName = options.packageName ?? DEFAULT_PACKAGE;
  }

  private async runAdb(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync(this.adbPath, args, { timeout: 15_000, maxBuffer: 1024 * 1024 });
  }

  async isAdbAvailable(): Promise<boolean> {
    try {
      await this.runAdb(['version']);
      return true;
    } catch {
      return false;
    }
  }

  async getConnectedDevices(): Promise<AdbDevice[]> {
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

  async enableForwarding(deviceId: string, localPort: number, remotePort: number): Promise<boolean> {
    if (!isSafeAdbSerial(deviceId)) return false;
    try {
      await this.runAdb(['-s', deviceId, 'forward', `tcp:${localPort}`, `tcp:${remotePort}`]);
      // Reverse lets the phone reach the desktop's signaling socket on 127.0.0.1.
      try {
        await this.runAdb(['-s', deviceId, 'reverse', `tcp:${localPort}`, `tcp:${remotePort}`]);
      } catch (revErr) {
        this.emit('log', `[UsbService] Warning setting up ADB reverse: ${String(revErr)}`);
      }
      return true;
    } catch (err) {
      this.emit('log', `[UsbService] Error setting up USB port forwarding: ${String(err)}`);
      return false;
    }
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

  async disableForwarding(localPort: number, deviceId?: string): Promise<void> {
    const base = deviceId && isSafeAdbSerial(deviceId) ? ['-s', deviceId] : [];
    try {
      await this.runAdb([...base, 'forward', '--remove', `tcp:${localPort}`]);
    } catch {
      // nothing to remove
    }
    try {
      await this.runAdb([...base, 'reverse', '--remove', `tcp:${localPort}`]);
    } catch {
      // nothing to remove
    }
  }
}
