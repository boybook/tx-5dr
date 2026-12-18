import fs from 'node:fs';
import path from 'node:path';
import { getAppLogPath } from '../appPaths.js';
import { redactSensitiveLogValue, redactSensitiveText } from '../sensitiveLog.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type StderrMode = 'always' | 'fallback';

export interface Logger {
  debug: (msg: string, ctx?: unknown) => void;
  info: (msg: string, ctx?: unknown) => void;
  warn: (msg: string, err?: unknown) => void;
  error: (msg: string, err?: unknown) => void;
}

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

let fileLogPath: string | null = null;
let minLevel: LogLevel = 'info';

let stderrMode: StderrMode = 'always';
let stderrFailed = false;

function disableStderr(): void {
  if (stderrFailed) return;
  stderrFailed = true;
  // Never report a sink failure through the logger or the stdout handshake.
  appendToFile(`[${new Date().toISOString()}] [WARN ] [Logger] Disabled stderr after write failure\n`);
}

// Writes can fail asynchronously. Keep listening for errors from queued writes
// even after the first failure, before the supervisor installs global handlers.
process.stderr.on('error', disableStderr);

export function getSupervisorStderrMode(options: {
  isPackaged: boolean;
  isTTY: boolean;
  forceStderr: boolean;
}): StderrMode {
  if (!options.isPackaged || options.isTTY || options.forceStderr) return 'always';
  return 'fallback';
}

export function configureFileLogger(options: { logFile?: string; level?: LogLevel; stderr?: StderrMode } = {}): string {
  const target = options.logFile ?? getAppLogPath();
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  } catch {
    // Keep the target so fallback stderr can report when the file sink is unavailable.
  }
  fileLogPath = target;
  if (options.level) minLevel = options.level;
  if (options.stderr) {
    stderrMode = options.stderr;
  }
  return target;
}

export function getConfiguredLogFilePath(): string {
  return fileLogPath ?? getAppLogPath();
}

function serializeContext(ctx: unknown): string {
  if (ctx === undefined) return '';
  const safe = redactSensitiveLogValue(ctx);
  if (safe instanceof Error) {
    return ` ${safe.stack || safe.message}`;
  }
  if (typeof safe === 'string') return ` ${safe}`;
  try {
    return ` ${JSON.stringify(safe)}`;
  } catch {
    return ` ${String(safe)}`;
  }
}

function rotateIfNeeded(target: string): void {
  try {
    const stat = fs.statSync(target);
    if (stat.size >= MAX_LOG_BYTES) {
      const oldPath = target.replace(/\.log$/, '.old.log');
      fs.rmSync(oldPath, { force: true });
      fs.renameSync(target, oldPath);
    }
  } catch {
    // File does not exist yet or cannot be rotated; ignore.
  }
}

function emit(level: LogLevel, module: string, msg: string, ctx?: unknown): void {
  if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[minLevel]) return;
  const timestamp = new Date().toISOString();
  const safeMessage = redactSensitiveText(`[${module}] ${msg}`);
  const line = `[${timestamp}] [${level.toUpperCase().padEnd(5)}] ${safeMessage}${serializeContext(ctx)}\n`;

  const fileWritten = appendToFile(line);
  if (!stderrFailed && (stderrMode === 'always' || (!fileWritten && stderrMode === 'fallback'))) {
    try {
      process.stderr.write(line);
    } catch {
      disableStderr();
    }
  }
}

function appendToFile(line: string): boolean {
  if (!fileLogPath) return false;
  try {
    rotateIfNeeded(fileLogPath);
    fs.appendFileSync(fileLogPath, line, 'utf8');
    return true;
  } catch {
    // Avoid recursive logging failures.
    return false;
  }
}

export function createLogger(module: string): Logger {
  return {
    debug: (msg, ctx) => emit('debug', module, msg, ctx),
    info: (msg, ctx) => emit('info', module, msg, ctx),
    warn: (msg, err) => emit('warn', module, msg, err),
    error: (msg, err) => emit('error', module, msg, err),
  };
}
