import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { z } from 'zod';
import { RadioError, RadioErrorCode, RadioErrorSeverity } from '../utils/errors/RadioError.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('AndroidSerialLineControl');

/**
 * DTR/RTS control for USB serial ports bridged by the TX-5DR Android app.
 *
 * Android exposes each USB adapter to Linux as a PTY, and PTYs have no
 * modem-control lines. The app therefore serves a per-port line-control
 * socket (protocol in tx5dr-android-bridge docs/serial-line-control.md) and
 * announces it as `lineControl` in the serial devices file.
 */

export const ANDROID_SERIAL_LINE_CONTROL_PROTOCOL = 1;
const DEFAULT_REQUEST_TIMEOUT_MS = 2000;
const MAX_RESPONSE_LINE_BYTES = 4096;

export interface SerialLineLevels {
  dtr?: boolean;
  rts?: boolean;
}

const AndroidSerialDevicesFileSchema = z.object({
  ports: z.array(z.object({
    path: z.string(),
    lineControl: z.object({
      protocol: z.number().int(),
      socket: z.string().min(1),
    }).optional(),
  }).loose()),
}).loose();

const LineControlResponseSchema = z.union([
  z.object({
    id: z.number().int().nullable(),
    ok: z.literal(true),
    dtr: z.boolean().nullable(),
    rts: z.boolean().nullable(),
    protocol: z.number().int().optional(),
    path: z.string().optional(),
  }).loose(),
  z.object({
    id: z.number().int().nullable(),
    ok: z.literal(false),
    code: z.string(),
    error: z.string(),
  }).loose(),
]);

export type AndroidSerialLineControlResolution =
  | { kind: 'not-android' }
  | { kind: 'unsupported'; path: string }
  | { kind: 'available'; path: string; socketPath: string };

/**
 * Finds the line-control channel for a serial path. `not-android` means the
 * path is not a bridged Android port and normal serial ioctls apply.
 */
export async function resolveAndroidSerialLineControl(
  path: string,
  devicesFile: string | undefined = process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE?.trim(),
): Promise<AndroidSerialLineControlResolution> {
  if (!devicesFile || !path) return { kind: 'not-android' };
  let raw: string;
  try {
    raw = await readFile(devicesFile, 'utf8');
  } catch (error) {
    logger.warn('Android serial devices file is unreadable', { devicesFile, error: formatError(error) });
    return { kind: 'not-android' };
  }
  const parsed = AndroidSerialDevicesFileSchema.safeParse(safeJsonParse(raw));
  if (!parsed.success) {
    logger.warn('Android serial devices file has an unexpected shape', { devicesFile });
    return { kind: 'not-android' };
  }
  const port = parsed.data.ports.find((candidate) => candidate.path === path);
  if (!port) return { kind: 'not-android' };
  if (!port.lineControl || port.lineControl.protocol !== ANDROID_SERIAL_LINE_CONTROL_PROTOCOL) {
    return { kind: 'unsupported', path };
  }
  return { kind: 'available', path, socketPath: port.lineControl.socket };
}

/** Error for a DTR/RTS feature on an Android port whose app cannot drive the lines. */
export function androidSerialLineControlUnsupportedError(path: string, feature: 'ptt' | 'cwKey' | 'lines'): RadioError {
  return new RadioError({
    code: RadioErrorCode.UNSUPPORTED_MODE,
    message: `Android serial port ${path} does not support DTR/RTS line control (${feature}); the TX-5DR Android app is too old`,
    userMessage: 'This TX-5DR Android app cannot drive DTR/RTS. Update the Android app, or choose CAT PTT.',
    userMessageKey: 'radio:error.androidSerialLineControlUnsupported',
    userMessageParams: { port: path },
    severity: RadioErrorSeverity.ERROR,
    suggestions: [
      'radio:error.suggestion.updateAndroidApp',
      'radio:error.suggestion.useCatPtt',
    ],
    context: { port: path, feature },
  });
}

export class AndroidSerialLineControlError extends Error {
  constructor(
    message: string,
    readonly reason: 'unavailable' | 'protocol' | 'timeout' | 'closed' | 'device',
  ) {
    super(message);
    this.name = 'AndroidSerialLineControlError';
  }
}

interface PendingRequest {
  resolve: (levels: { dtr: boolean | null; rts: boolean | null }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * One connection to an Android line-control socket. Requests are pipelined
 * and answered in order; `set` resolves only after Android reports that the
 * USB control transfer completed. A timed-out request closes the connection,
 * which makes Android release the lines once no other client remains.
 */
export class AndroidSerialLineControlClient {
  private nextId = 1;
  private buffer = '';
  private readonly pending = new Map<number, PendingRequest>();
  private closedError: AndroidSerialLineControlError | null = null;
  private readonly closeListeners = new Set<(error: Error) => void>();

  private constructor(
    private readonly socket: net.Socket,
    readonly path: string,
    private readonly requestTimeoutMs: number,
  ) {
    socket.setNoDelay(true);
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('error', (error) => this.fail(new AndroidSerialLineControlError(
      `Line control socket error for ${path}: ${error.message}`,
      'closed',
    )));
    socket.on('close', () => this.fail(new AndroidSerialLineControlError(
      `Line control socket closed for ${path}`,
      'closed',
    )));
  }

  static async connect(
    socketPath: string,
    path: string,
    options: { requestTimeoutMs?: number } = {},
  ): Promise<AndroidSerialLineControlClient> {
    const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const candidate = net.createConnection(socketPath);
      const timer = setTimeout(() => {
        candidate.destroy();
        reject(new AndroidSerialLineControlError(`Timed out connecting to line control for ${path}`, 'unavailable'));
      }, timeoutMs);
      candidate.once('connect', () => {
        clearTimeout(timer);
        candidate.removeAllListeners('error');
        resolve(candidate);
      });
      candidate.once('error', (error) => {
        clearTimeout(timer);
        reject(new AndroidSerialLineControlError(
          `Line control for ${path} is unavailable (${socketPath}): ${error.message}`,
          'unavailable',
        ));
      });
    });
    const client = new AndroidSerialLineControlClient(socket, path, timeoutMs);
    try {
      const hello = await client.request({ op: 'hello' });
      if (hello.protocol !== ANDROID_SERIAL_LINE_CONTROL_PROTOCOL) {
        throw new AndroidSerialLineControlError(
          `Unsupported line control protocol ${String(hello.protocol)} for ${path}`,
          'protocol',
        );
      }
    } catch (error) {
      client.destroy();
      throw error;
    }
    return client;
  }

  get isClosed(): boolean {
    return this.closedError !== null;
  }

  onClose(listener: (error: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  /** Drives the given lines; omitted lines keep their level. */
  async set(levels: SerialLineLevels): Promise<{ dtr: boolean | null; rts: boolean | null }> {
    if (levels.dtr === undefined && levels.rts === undefined) {
      throw new Error('set needs dtr or rts');
    }
    const result = await this.request({ op: 'set', ...levels });
    return { dtr: result.dtr, rts: result.rts };
  }

  /** Graceful close; Android releases asserted lines when its last client leaves. */
  async close(): Promise<void> {
    if (this.closedError) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { this.socket.destroy(); resolve(); }, 500);
      this.socket.once('close', () => { clearTimeout(timer); resolve(); });
      this.socket.end();
    });
  }

  destroy(): void {
    this.socket.destroy();
  }

  private request(body: Record<string, unknown>): Promise<z.infer<typeof LineControlResponseSchema> & { ok: true }> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AndroidSerialLineControlError(
          `Line control request ${String(body.op)} timed out after ${this.requestTimeoutMs}ms for ${this.path}`,
          'timeout',
        ));
        // A late answer must not be mistaken for a newer request; closing also
        // lets Android release the lines.
        this.fail(new AndroidSerialLineControlError(
          `Line control for ${this.path} closed after a timed-out request`,
          'closed',
        ));
        this.socket.destroy();
      }, this.requestTimeoutMs);
      this.pending.set(id, {
        resolve: resolve as PendingRequest['resolve'],
        reject,
        timer,
      });
      this.socket.write(`${JSON.stringify({ id, ...body })}\n`);
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.onLine(line);
      newline = this.buffer.indexOf('\n');
    }
    if (this.buffer.length > MAX_RESPONSE_LINE_BYTES) {
      this.fail(new AndroidSerialLineControlError(`Oversized line control response for ${this.path}`, 'protocol'));
      this.socket.destroy();
    }
  }

  private onLine(line: string): void {
    const parsed = LineControlResponseSchema.safeParse(safeJsonParse(line));
    if (!parsed.success || parsed.data.id === null) {
      this.fail(new AndroidSerialLineControlError(`Malformed line control response for ${this.path}`, 'protocol'));
      this.socket.destroy();
      return;
    }
    const pending = this.pending.get(parsed.data.id);
    if (!pending) return;
    this.pending.delete(parsed.data.id);
    clearTimeout(pending.timer);
    if (parsed.data.ok) {
      (pending.resolve as (value: unknown) => void)(parsed.data);
    } else {
      pending.reject(new AndroidSerialLineControlError(
        `Android rejected line control for ${this.path}: ${parsed.data.code}: ${parsed.data.error}`,
        'device',
      ));
    }
  }

  private fail(error: AndroidSerialLineControlError): void {
    if (this.closedError) return;
    this.closedError = error;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
    for (const listener of this.closeListeners) listener(error);
    this.closeListeners.clear();
  }
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
