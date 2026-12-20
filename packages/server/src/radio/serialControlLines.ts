import { SerialPort } from 'serialport';
import {
  AndroidSerialLineControlClient,
  androidSerialLineControlUnsupportedError,
  resolveAndroidSerialLineControl,
} from './androidSerialLineControl.js';

export interface SerialControlLineLevels {
  dtr: boolean;
  rts: boolean;
}

/**
 * Modem-control lines (DTR/RTS) of one serial path, used for PTT and CW keying
 * without data traffic. `set` resolves once the levels were applied.
 */
export interface SerialControlLines {
  set(levels: SerialControlLineLevels): Promise<void>;
  close(): Promise<void>;
}

export interface OpenSerialControlLinesOptions {
  /** Which feature needs the lines; used in the unsupported-app error. */
  feature: 'ptt' | 'cwKey';
}

/**
 * Opens the lines of `path`. A port bridged by the TX-5DR Android app uses its
 * line-control socket, because the Linux PTY it appears as has no modem lines;
 * an app too old to provide that socket is reported instead of silently ignored.
 */
export async function openSerialControlLines(
  path: string,
  options: OpenSerialControlLinesOptions,
): Promise<SerialControlLines> {
  const android = await resolveAndroidSerialLineControl(path);
  if (android.kind === 'unsupported') {
    throw androidSerialLineControlUnsupportedError(path, options.feature);
  }
  if (android.kind === 'available') {
    return AndroidSerialControlLines.open(path, android.socketPath);
  }
  return NodeSerialControlLines.open(path);
}

class NodeSerialControlLines implements SerialControlLines {
  private constructor(private readonly port: SerialPort) {}

  static async open(path: string): Promise<NodeSerialControlLines> {
    const port = new SerialPort({ path, baudRate: 9600, autoOpen: false });
    await new Promise<void>((resolve, reject) => port.open(error => error ? reject(error) : resolve()));
    return new NodeSerialControlLines(port);
  }

  async set(levels: SerialControlLineLevels): Promise<void> {
    // node-serialport drives every modem line on each set() and fills omitted
    // ones with defaults (high), so both lines are always written.
    await new Promise<void>((resolve, reject) => this.port.set(
      { dtr: levels.dtr, rts: levels.rts },
      error => error ? reject(error) : resolve(),
    ));
  }

  async close(): Promise<void> {
    // A close error (for example an already closed port) leaves nothing to release.
    await new Promise<void>((resolve) => this.port.close(() => resolve()));
  }
}

/**
 * Android line control. If the socket drops (USB session restarted), the next
 * `set` reconnects once; Android has already released the lines on disconnect
 * and every `set` writes both lines, so no earlier state needs restoring.
 */
class AndroidSerialControlLines implements SerialControlLines {
  private closed = false;

  private constructor(
    private readonly path: string,
    private readonly socketPath: string,
    private client: AndroidSerialLineControlClient,
  ) {}

  static async open(path: string, socketPath: string): Promise<AndroidSerialControlLines> {
    const client = await AndroidSerialLineControlClient.connect(socketPath, path);
    return new AndroidSerialControlLines(path, socketPath, client);
  }

  async set(levels: SerialControlLineLevels): Promise<void> {
    if (this.closed) throw new Error(`Serial control lines for ${this.path} are closed`);
    if (this.client.isClosed) {
      this.client = await AndroidSerialLineControlClient.connect(this.socketPath, this.path);
    }
    await this.client.set({ dtr: levels.dtr, rts: levels.rts });
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.client.close();
  }
}
