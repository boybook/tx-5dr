import fs from 'node:fs';
import path from 'node:path';
import { getAppLogsDir } from './appPaths.js';
import { redactSensitiveText } from './sensitiveLog.js';

export type StartupLogSourceId = 'app' | 'server' | 'client-tools';
export type StartupErrorKind =
  | 'vc_runtime'
  | 'server_timeout'
  | 'web_timeout'
  | 'port_conflict'
  | 'native_module'
  | 'child_crash'
  | 'child_start_failed'
  | 'unknown';
export type StartupErrorActionId = 'open-vc-runtime-download' | 'open-station-manager';

export interface StartupLogLine {
  id: number;
  source: StartupLogSourceId;
  text: string;
  time: string;
}

export interface StartupLogSourceStatus {
  source: StartupLogSourceId;
  label: string;
  path: string;
  exists: boolean;
  size: number;
  error: string | null;
}

export interface StartupErrorAction {
  id: StartupErrorActionId;
  label: string;
  style: 'primary';
}

export interface StartupErrorPayload {
  kind: StartupErrorKind;
  title: string;
  message: string;
  detail?: string;
  processName?: string;
  actions?: StartupErrorAction[];
}

export interface StartupLogsPayload {
  snapshot: boolean;
  sources: StartupLogSourceStatus[];
  lines: StartupLogLine[];
  startupError: StartupErrorPayload | null;
}

interface StartupLogFileState {
  source: StartupLogSourceId;
  label: string;
  path: string;
  offset: number;
  exists: boolean;
  size: number;
  error: string | null;
}

const MAX_LINES = 300;
const INITIAL_LINES = 200;
const TAIL_BYTES = 96 * 1024;
const MAX_READ_BYTES = 256 * 1024;
const POLL_INTERVAL_MS = 150;

function extractTime(line: string, fallback: string): string {
  const match = line.match(/^\[(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\]/);
  return match?.[1] ?? fallback;
}

function readTail(filePath: string): { lines: string[]; size: number; error: string | null } {
  try {
    const stat = fs.statSync(filePath);
    const readBytes = Math.min(stat.size, TAIL_BYTES);
    const start = Math.max(0, stat.size - readBytes);
    const fd = fs.openSync(filePath, 'r');
    try {
      const buffer = Buffer.alloc(readBytes);
      fs.readSync(fd, buffer, 0, readBytes, start);
      const raw = buffer.toString('utf8');
      const all = raw.split(/\r?\n/).filter(Boolean);
      return { lines: all.slice(-INITIAL_LINES), size: stat.size, error: null };
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { lines: [], size: 0, error: null };
    }
    return { lines: [], size: 0, error: error instanceof Error ? error.message : String(error) };
  }
}

export class StartupLogHub {
  private states: StartupLogFileState[] | null = null;
  private lines: StartupLogLine[] = [];
  private nextId = 1;
  private startupError: StartupErrorPayload | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly listeners = new Set<(payload: StartupLogsPayload) => void>();

  constructor(private readonly logsDir: string = getAppLogsDir()) {}

  private ensureInitialized(): StartupLogFileState[] {
    if (this.states) return this.states;
    const specs: Array<{ source: StartupLogSourceId; label: string; fileName: string }> = [
      { source: 'app', label: 'App', fileName: 'app.log' },
      { source: 'server', label: 'Server', fileName: 'tx5dr-server.log' },
      { source: 'client-tools', label: 'Web', fileName: 'client-tools.log' },
    ];
    this.states = specs.map((spec) => {
      const filePath = path.join(this.logsDir, spec.fileName);
      const tail = readTail(filePath);
      const exists = fs.existsSync(filePath);
      for (const text of tail.lines) {
        this.pushLine(spec.source, text);
      }
      return {
        source: spec.source,
        label: spec.label,
        path: filePath,
        offset: tail.size,
        exists,
        size: tail.size,
        error: tail.error,
      };
    });
    return this.states;
  }

  private pushLine(source: StartupLogSourceId, rawText: string): StartupLogLine {
    const text = redactSensitiveText(rawText);
    const now = new Date().toISOString();
    const line: StartupLogLine = {
      id: this.nextId++,
      source,
      text,
      time: extractTime(text, now),
    };
    this.lines.push(line);
    if (this.lines.length > MAX_LINES) {
      this.lines = this.lines.slice(-MAX_LINES);
    }
    return line;
  }

  getSnapshot(): StartupLogsPayload {
    const states = this.ensureInitialized();
    return {
      snapshot: true,
      sources: states.map(s => ({
        source: s.source,
        label: s.label,
        path: s.path,
        exists: s.exists,
        size: s.size,
        error: s.error,
      })),
      lines: [...this.lines],
      startupError: this.startupError,
    };
  }

  setStartupError(error: StartupErrorPayload | null): void {
    this.startupError = error;
    this.broadcast({
      snapshot: false,
      sources: this.getSnapshot().sources,
      lines: [],
      startupError: this.startupError,
    });
  }

  getStartupError(): StartupErrorPayload | null {
    return this.startupError;
  }

  subscribe(listener: (payload: StartupLogsPayload) => void): () => void {
    this.ensureInitialized();
    this.listeners.add(listener);
    if (!this.timer) {
      this.timer = setInterval(() => this.poll(), POLL_INTERVAL_MS);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
  }

  private poll(): void {
    const states = this.ensureInitialized();
    const added: StartupLogLine[] = [];
    for (const state of states) {
      try {
        if (!fs.existsSync(state.path)) {
          state.exists = false;
          state.size = 0;
          state.offset = 0;
          continue;
        }
        const stat = fs.statSync(state.path);
        state.exists = true;
        if (stat.size < state.offset) {
          state.offset = 0;
        }
        state.size = stat.size;
        state.error = null;
        if (stat.size <= state.offset) continue;
        const length = Math.min(stat.size - state.offset, MAX_READ_BYTES);
        const fd = fs.openSync(state.path, 'r');
        try {
          const buf = Buffer.alloc(length);
          fs.readSync(fd, buf, 0, length, state.offset);
          state.offset += length;
          for (const line of buf.toString('utf8').split(/\r?\n/).filter(Boolean)) {
            added.push(this.pushLine(state.source, line));
          }
        } finally {
          fs.closeSync(fd);
        }
      } catch (error) {
        state.error = error instanceof Error ? error.message : String(error);
      }
    }
    if (added.length > 0) {
      this.broadcast({
        snapshot: false,
        sources: states.map(s => ({
          source: s.source,
          label: s.label,
          path: s.path,
          exists: s.exists,
          size: s.size,
          error: s.error,
        })),
        lines: added,
        startupError: this.startupError,
      });
    }
  }

  private broadcast(payload: StartupLogsPayload): void {
    for (const listener of this.listeners) {
      try {
        listener(payload);
      } catch {
        // ignore listener failure
      }
    }
  }
}
