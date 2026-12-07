import fs from 'node:fs';
import path from 'node:path';
import { getAppLogPath } from '../appPaths.js';
import { redactSensitiveLogValue, redactSensitiveText } from '../sensitiveLog.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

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

export function configureFileLogger(options: { logFile?: string; level?: LogLevel } = {}): string {
  const target = options.logFile ?? getAppLogPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fileLogPath = target;
  if (options.level) minLevel = options.level;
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

  // Write to stderr so stdout stays strictly reserved for the JSON ready handshake.
  try {
    process.stderr.write(line);
  } catch {
    // ignore broken pipe
  }

  if (!fileLogPath) return;
  try {
    rotateIfNeeded(fileLogPath);
    fs.appendFileSync(fileLogPath, line, 'utf8');
  } catch {
    // Avoid recursive logging failures.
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
