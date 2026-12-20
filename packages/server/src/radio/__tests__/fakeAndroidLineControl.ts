import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Stand-in for the TX-5DR Android app's serial line-control socket
 * (tx5dr-android-bridge docs/serial-line-control.md, protocol 1). Only the
 * external device boundary is replaced; the Host client code is real.
 */
export interface FakeAndroidLineControl {
  readonly portPath: string;
  readonly devicesFile: string;
  readonly socketPath: string;
  /** Every applied set, in order, including releases on disconnect. */
  readonly writes: Array<{ dtr?: boolean; rts?: boolean; source: 'client' | 'release' }>;
  readonly levels: { dtr: boolean | null; rts: boolean | null };
  readonly clientCount: () => number;
  /** Requests received, including hello. */
  readonly requests: Array<Record<string, unknown>>;
  failNextSet(message: string): void;
  /** Hold responses until the returned function is called. */
  holdResponses(): () => void;
  dropClients(): void;
  close(): Promise<void>;
}

export async function startFakeAndroidLineControl(options: {
  lineControl?: boolean;
  protocol?: number;
} = {}): Promise<FakeAndroidLineControl> {
  const dir = await mkdtemp(join(tmpdir(), 'tx5dr-android-ctl-'));
  const portPath = '/opt/tx5dr-data/android-dev/ttyUSB0';
  const socketPath = join(dir, 'serial-ttyUSB0-ctl.sock');
  const devicesFile = join(dir, 'android-serial-devices.json');
  const lineControl = options.lineControl ?? true;
  await writeFile(devicesFile, JSON.stringify({
    updatedAt: Date.now(),
    running: true,
    ports: [{
      path: portPath,
      bridgeSocket: '/opt/tx5dr-data/runtime/sockets/serial-ttyUSB0.sock',
      ...(lineControl ? { lineControl: { protocol: options.protocol ?? 1, socket: socketPath } } : {}),
    }],
  }));

  const writes: FakeAndroidLineControl['writes'] = [];
  const requests: FakeAndroidLineControl['requests'] = [];
  const levels: FakeAndroidLineControl['levels'] = { dtr: null, rts: null };
  const mayBeHigh = { dtr: false, rts: false };
  const sockets = new Set<net.Socket>();
  let failNext: string | null = null;
  let held: Array<() => void> | null = null;

  const apply = (next: { dtr?: boolean; rts?: boolean }, source: 'client' | 'release') => {
    writes.push({ ...next, source });
    for (const line of ['dtr', 'rts'] as const) {
      if (next[line] !== undefined) {
        levels[line] = next[line]!;
        mayBeHigh[line] = next[line]!;
      }
    }
  };

  const server = net.createServer((socket) => {
    sockets.add(socket);
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        const request = JSON.parse(line) as Record<string, unknown>;
        requests.push(request);
        let response: Record<string, unknown>;
        if (request.op === 'hello') {
          response = { id: request.id, ok: true, protocol: options.protocol ?? 1, path: portPath, ...levels };
        } else if (request.op === 'set') {
          if (failNext) {
            response = { id: request.id, ok: false, code: 'driver-error', error: failNext };
            failNext = null;
          } else {
            const next: { dtr?: boolean; rts?: boolean } = {};
            if (typeof request.dtr === 'boolean') next.dtr = request.dtr;
            if (typeof request.rts === 'boolean') next.rts = request.rts;
            apply(next, 'client');
            response = { id: request.id, ok: true, ...levels };
          }
        } else {
          response = { id: request.id, ok: false, code: 'unsupported-op', error: 'Unsupported op' };
        }
        const send = () => { if (!socket.destroyed) socket.write(`${JSON.stringify(response)}\n`); };
        if (held) held.push(send); else send();
      }
    });
    socket.on('close', () => {
      sockets.delete(socket);
      if (sockets.size === 0 && (mayBeHigh.dtr || mayBeHigh.rts)) {
        apply({
          ...(mayBeHigh.dtr ? { dtr: false } : {}),
          ...(mayBeHigh.rts ? { rts: false } : {}),
        }, 'release');
      }
    });
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));

  return {
    portPath,
    devicesFile,
    socketPath,
    writes,
    levels,
    requests,
    clientCount: () => sockets.size,
    failNextSet(message) { failNext = message; },
    holdResponses() {
      held = [];
      return () => {
        const pending = held ?? [];
        held = null;
        pending.forEach(send => send());
      };
    },
    dropClients() {
      for (const socket of sockets) socket.destroy();
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** Waits until `predicate` holds, polling the event loop. */
export async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitUntil timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
