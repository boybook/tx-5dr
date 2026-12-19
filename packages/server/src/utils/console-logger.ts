/* eslint-disable @typescript-eslint/no-explicit-any */
import { appendFileSync } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getLogFilePath } from './app-paths.js';
import { redactSensitiveLogValue, redactSensitiveText } from './sensitive-log.js';
import { formatLogArgs } from './log-format.js';

export { formatLogArgs } from './log-format.js';

type ConsoleWrite = (...args: any[]) => void;

/**
 * Wraps a console method so a failed stdout/stderr (for example EPIPE after
 * the reading parent exited) disables only that terminal output. Without the
 * stream 'error' listener the failure surfaces as an uncaughtException, whose
 * handler logs again and fails again, which spins the process at full CPU.
 */
export function createTerminalOutput(stream: NodeJS.EventEmitter, write: ConsoleWrite): ConsoleWrite {
  let enabled = true;
  stream.on('error', () => { enabled = false; });
  return (...args: any[]) => {
    if (!enabled) return;
    try {
      write(...args);
    } catch {
      enabled = false;
    }
  };
}

/**
 * File logger with console interception.
 * Overrides console.* methods to write all output to a local log file,
 * while passing through to the original console unchanged.
 * Level filtering is handled upstream by createLogger. Raw console.debug is
 * persisted only when debug logging is explicitly enabled.
 */
export class ConsoleLogger {
  private static instance: ConsoleLogger | null = null;
  private logFilePath: string = '';
  private isInitialized: boolean = false;
  private logQueue: string[] = [];
  private isWriting: boolean = false;
  /** Entries handed to the async append that has not completed yet. */
  private inFlight: string[] | null = null;

  // Keep references to original console methods to avoid infinite recursion
  private readonly originalConsole = {
    log:   console.log.bind(console),
    error: console.error.bind(console),
    warn:  console.warn.bind(console),
    info:  console.info.bind(console),
    debug: console.debug.bind(console),
  };

  /** Terminal writers that stop after their stream fails. */
  private terminal: Record<'log' | 'error' | 'warn' | 'info' | 'debug', ConsoleWrite> = this.originalConsole;

  private constructor() {}

  static getInstance(): ConsoleLogger {
    if (!ConsoleLogger.instance) {
      ConsoleLogger.instance = new ConsoleLogger();
    }
    return ConsoleLogger.instance;
  }

  /**
   * Initialize: resolve log file path, ensure file exists, install console override.
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) return;

    this.logFilePath = await getLogFilePath('tx5dr-server.log');
    await this.ensureLogFile();
    this.overrideConsole();
    this.isInitialized = true;
    this.writeLogEntry('INFO', 'FileLogger', 'Log system initialized, file: ' + this.logFilePath);
  }

  private async ensureLogFile(): Promise<void> {
    try {
      await fs.access(this.logFilePath);
    } catch {
      const dir = path.dirname(this.logFilePath);
      await fs.mkdir(dir, { recursive: true });
      const header = this.formatLogEntry('INFO', 'FileLogger', 'TX-5DR Server log file created');
      await fs.writeFile(this.logFilePath, header + '\n', 'utf-8');
    }
  }

  /**
   * Override console methods to intercept output for file writing.
   * No level filtering here — filtering is done by createLogger upstream.
   * The terminal receives the same single-line text as the file, so objects
   * never expand into multi-line util.inspect output.
   */
  private overrideConsole(): void {
    const self = this;
    const stdout = (write: ConsoleWrite) => createTerminalOutput(process.stdout, write);
    const stderr = (write: ConsoleWrite) => createTerminalOutput(process.stderr, write);
    this.terminal = {
      log: stdout(this.originalConsole.log),
      info: stdout(this.originalConsole.info),
      debug: stdout(this.originalConsole.debug),
      warn: stderr(this.originalConsole.warn),
      error: stderr(this.originalConsole.error),
    };
    const orig = this.terminal;
    const emit = (level: string, write: (line: string) => void, args: any[]) => {
      const line = self.formatArgs(args.map(arg => redactSensitiveLogValue(arg)));
      write(line);
      self.writeLogEntry(level, 'console', line);
    };

    console.log = (...args: any[]) => emit('INFO', orig.log, args);
    console.debug = (...args: any[]) => {
      const debugEnabled = process.env.LOG_LEVEL === 'debug' || process.env.TX5DR_STDOUT_DEBUG === '1';
      if (debugEnabled) emit('DEBUG', orig.debug, args);
    };
    console.warn = (...args: any[]) => emit('WARN', orig.warn, args);
    console.error = (...args: any[]) => emit('ERROR', orig.error, args);
    console.info = (...args: any[]) => emit('INFO', orig.info, args);
  }

  /**
   * Restore original console methods (called on process exit).
   */
  restore(): void {
    console.log   = this.originalConsole.log;
    console.error = this.originalConsole.error;
    console.warn  = this.originalConsole.warn;
    console.info  = this.originalConsole.info;
    console.debug = this.originalConsole.debug;
    this.writeLogEntry('INFO', 'FileLogger', 'Console restored, log system shutting down');
    this.isInitialized = false;
  }

  private formatArgs(args: any[]): string {
    return formatLogArgs(args);
  }

  private formatLogEntry(level: string, category: string, message: string): string {
    const timestamp = new Date().toISOString();
    return `[${timestamp}] [${level.padEnd(5)}] [${category.padEnd(20)}] ${message}`;
  }

  private writeLogEntry(level: string, category: string, message: string): void {
    if (!this.isInitialized) return;
    const logEntry = this.formatLogEntry(level, category, redactSensitiveText(message));
    this.logQueue.push(logEntry);
    this.processLogQueue();
  }

  private async processLogQueue(): Promise<void> {
    if (this.isWriting || this.logQueue.length === 0) return;
    this.isWriting = true;
    try {
      const entries = this.logQueue.splice(0);
      this.inFlight = entries;
      await fs.appendFile(this.logFilePath, entries.join('\n') + '\n', 'utf-8');
    } catch (error) {
      this.terminal.error('[FileLogger] Failed to write log:', error);
    } finally {
      this.inFlight = null;
      this.isWriting = false;
      if (this.logQueue.length > 0) setImmediate(() => this.processLogQueue());
    }
  }

  /**
   * Direct file write (used for internal FileLogger messages only).
   */
  writeLog(level: 'INFO' | 'ERROR' | 'WARN' | 'DEBUG', category: string, message: string): void {
    this.writeLogEntry(level, category, message);
  }

  /**
   * Synchronously flush all queued log entries to disk.
   * Use at critical boot milestones to ensure logs survive a subsequent crash.
   */
  flushSync(options: { beforeExit?: boolean } = {}): void {
    // Before exit, an async append still in flight would be lost, so write
    // its entries too; a rare duplicate line beats losing shutdown logs.
    const inFlight = options.beforeExit ? (this.inFlight ?? []) : [];
    if (options.beforeExit) this.inFlight = null;
    const entries = [...inFlight, ...this.logQueue.splice(0)];
    if (entries.length === 0) return;
    try {
      appendFileSync(this.logFilePath, entries.join('\n') + '\n', 'utf-8');
    } catch (error) {
      this.terminal.error('[FileLogger] flushSync failed:', error);
    }
  }

  getLogFilePath(): string { return this.logFilePath; }

  async getLogFileSize(): Promise<number> {
    try { return (await fs.stat(this.logFilePath)).size; } catch { return 0; }
  }

  async cleanupOldLogs(daysToKeep: number = 7): Promise<void> {
    try {
      const logDir = path.dirname(this.logFilePath);
      const files = await fs.readdir(logDir);
      const cutoffTime = Date.now() - (daysToKeep * 24 * 60 * 60 * 1000);
      for (const file of files.filter(f => f.startsWith('tx5dr-server') && f.endsWith('.log'))) {
        const filePath = path.join(logDir, file);
        try {
          const stats = await fs.stat(filePath);
          if (stats.mtime.getTime() < cutoffTime) {
            await fs.unlink(filePath);
            this.writeLogEntry('INFO', 'FileLogger', `Deleted old log file: ${file}`);
          }
        } catch (error) {
          this.writeLogEntry('WARN', 'FileLogger', `Failed to delete log file: ${file}, ${error}`);
        }
      }
    } catch (error) {
      this.writeLogEntry('ERROR', 'FileLogger', `Log cleanup error: ${error}`);
    }
  }

  async rotateLogIfNeeded(maxSizeBytes: number = 10 * 1024 * 1024): Promise<void> {
    if ((await this.getLogFileSize()) <= maxSizeBytes) return;
    const timestamp = new Date().toISOString().slice(0, 19).replace(/[:-]/g, '');
    const rotatedPath = this.logFilePath.replace('.log', `_${timestamp}.log`);
    try {
      await fs.rename(this.logFilePath, rotatedPath);
      await this.ensureLogFile();
      this.writeLogEntry('INFO', 'FileLogger', `Log rotated to: ${path.basename(rotatedPath)}`);
    } catch (error) {
      this.writeLogEntry('ERROR', 'FileLogger', `Log rotation failed: ${error}`);
    }
  }
}

export async function initializeConsoleLogger(): Promise<ConsoleLogger> {
  const logger = ConsoleLogger.getInstance();
  await logger.initialize();
  return logger;
}
