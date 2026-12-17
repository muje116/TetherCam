import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const MAX_MEMORY_LINES = 500;
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * Lightweight structured logger with an in-memory ring buffer (for the
 * diagnostics panel) and a size-capped log file on disk.
 */
export class AppLogger extends EventEmitter {
  private lines: string[] = [];
  private logPath: string | null = null;
  private stream: fs.WriteStream | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingWrites: string[] = [];
  private fileDisabled = false;

  constructor(logDirectory?: string) {
    super();
    if (logDirectory) {
      try {
        fs.mkdirSync(logDirectory, { recursive: true });
        this.logPath = path.join(logDirectory, 'tethercam.log');
        this.rotateIfNeeded();
        this.stream = fs.createWriteStream(this.logPath, { flags: 'a' });
        this.stream.on('error', () => {
          this.fileDisabled = true;
          this.stream = null;
        });
      } catch {
        this.fileDisabled = true;
      }
    }
  }

  private rotateIfNeeded(): void {
    if (!this.logPath) return;
    try {
      const stat = fs.statSync(this.logPath);
      if (stat.size > MAX_LOG_FILE_BYTES) {
        const backup = `${this.logPath}.1`;
        try {
          fs.rmSync(backup, { force: true });
        } catch {
          // ignore
        }
        fs.renameSync(this.logPath, backup);
      }
    } catch {
      // file does not exist yet
    }
  }

  log(level: LogLevel, message: string): void {
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}`;
    this.lines.push(line);
    if (this.lines.length > MAX_MEMORY_LINES) {
      this.lines.splice(0, this.lines.length - MAX_MEMORY_LINES);
    }
    this.emit('line', line);

    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);

    this.enqueueFileWrite(line);
  }

  info(message: string): void {
    this.log('info', message);
  }

  warn(message: string): void {
    this.log('warn', message);
  }

  error(message: string): void {
    this.log('error', message);
  }

  debug(message: string): void {
    if (process.env.TETHERCAM_DEBUG) this.log('debug', message);
  }

  private enqueueFileWrite(line: string): void {
    if (!this.stream || this.fileDisabled) return;
    this.pendingWrites.push(`${line}\n`);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 250);
  }

  private flush(): void {
    const stream = this.stream;
    if (!stream || this.pendingWrites.length === 0) return;
    const payload = this.pendingWrites.join('');
    this.pendingWrites = [];
    try {
      stream.write(payload);
    } catch {
      // ignore disk errors
    }
  }

  getLines(): string[] {
    return [...this.lines];
  }

  getLogPath(): string | null {
    return this.logPath;
  }

  close(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flush();
    try {
      this.stream?.end();
    } catch {
      // ignore
    }
    this.stream = null;
  }
}
