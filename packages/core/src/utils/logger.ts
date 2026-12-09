/**
 * Cross-environment logger for @tx5dr/core.
 * - Node.js: level controlled by process.env.LOG_LEVEL (default info in dev, warn in prod).
 *   Debug is additionally module-scoped through TX5DR_DEBUG_MODULES, matching the
 *   server logger, so a global debug level cannot flood the log with per-slot
 *   timing records from core.
 * - Browser: defaults to info level (debug suppressed)
 * Every record is a single line: context objects are rendered as compact JSON.
 * No file writing — runtime environments (server/web) handle persistence.
 */

const LEVELS: Record<string, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function getEnv(name: string): string | undefined {
  if (typeof process !== 'undefined' && process.env) {
    return process.env[name];
  }
  return undefined;
}

function getLogLevel(): string {
  if (typeof process !== 'undefined' && process.env) {
    return process.env.LOG_LEVEL ||
      (process.env.NODE_ENV === 'production' ? 'warn' : 'info');
  }
  return 'info'; // browser default: suppress debug
}

function isDebugModuleEnabled(module: string): boolean {
  const patterns = (getEnv('TX5DR_DEBUG_MODULES') || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return patterns.some((pattern) => {
    if (pattern === '*') return true;
    if (pattern.endsWith('*')) return module.startsWith(pattern.slice(0, -1));
    return module === pattern;
  });
}

function shouldLog(level: string, module: string): boolean {
  if (level === 'debug' && !isDebugModuleEnabled(module)) return false;
  return (LEVELS[level] ?? 0) >= (LEVELS[getLogLevel()] ?? 1);
}

function formatContext(ctx: unknown): string {
  if (ctx instanceof Error) return ctx.stack || `${ctx.name}: ${ctx.message}`;
  if (typeof ctx === 'object' && ctx !== null) {
    try {
      return JSON.stringify(ctx, (_key, value: unknown) => (
        value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value
      ));
    } catch {
      return String(ctx);
    }
  }
  return String(ctx);
}

function formatRecord(module: string, msg: string, ctx: unknown): string {
  const head = `[${module}] ${msg}`;
  return ctx === undefined ? head : `${head} ${formatContext(ctx)}`;
}

export interface Logger {
  debug: (msg: string, ctx?: unknown) => void;
  info:  (msg: string, ctx?: unknown) => void;
  warn:  (msg: string, err?: unknown) => void;
  error: (msg: string, err?: unknown) => void;
}

export function createLogger(module: string): Logger {
  return {
    debug: (msg, ctx) => {
      if (!shouldLog('debug', module)) return;
      console.debug(formatRecord(module, msg, ctx));
    },
    info: (msg, ctx) => {
      if (!shouldLog('info', module)) return;
      console.log(formatRecord(module, msg, ctx));
    },
    warn: (msg, err) => {
      if (!shouldLog('warn', module)) return;
      console.warn(formatRecord(module, msg, err));
    },
    error: (msg, err) => {
      console.error(formatRecord(module, msg, err));
    },
  };
}
