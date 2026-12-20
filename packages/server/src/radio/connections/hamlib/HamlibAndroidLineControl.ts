import type { RadioConnectionConfig } from '../IRadioConnection.js';
import { RadioError, RadioErrorCode, RadioErrorSeverity } from '../../../utils/errors/RadioError.js';
import { createLogger } from '../../../utils/logger.js';
import {
  AndroidSerialLineControlClient,
  androidSerialLineControlUnsupportedError,
  resolveAndroidSerialLineControl,
  type SerialLineLevels,
} from '../../androidSerialLineControl.js';

const logger = createLogger('HamlibAndroidLineControl');

type LineName = 'dtr' | 'rts';
type SignalState = 'ON' | 'OFF' | 'UNSET';

/**
 * Takes over the DTR/RTS work Hamlib cannot do on an Android-bridged port.
 *
 * The port is a Linux PTY, so Hamlib's modem ioctls fail there. For such a
 * port this plan (1) gives Hamlib `ptt_type NONE` and drives DTR/RTS PTT
 * through the Android line-control socket, and (2) applies `rts_state` /
 * `dtr_state` through the socket before Hamlib opens the port, removing them
 * from Hamlib's config. The connection's serialized PTT task still owns every
 * PTT write; this class only replaces the transport.
 *
 * An Android app without line control fails DTR/RTS PTT explicitly; initial
 * line levels are then left to Hamlib unchanged.
 */
export class HamlibAndroidLineControl {
  private pttAssertedState = false;
  private closed = false;

  private constructor(
    private readonly clients: Map<string, AndroidSerialLineControlClient>,
    private readonly ptt: { path: string; line: LineName } | null,
    private readonly initial: { path: string; levels: SerialLineLevels } | null,
    readonly omittedBackendKeys: ReadonlySet<string>,
  ) {}

  /** Returns null when the configuration needs no Android line control. */
  static async prepare(
    config: RadioConnectionConfig,
    resolve: typeof resolveAndroidSerialLineControl = resolveAndroidSerialLineControl,
  ): Promise<HamlibAndroidLineControl | null> {
    if (config.type !== 'serial' || !config.serial) return null;
    const backend = config.serial.backendConfig ?? {};
    const serialConfig = config.serial.serialConfig;
    const catPath = backend.rig_pathname || config.serial.path;
    const pttLine: LineName | null = config.pttMethod === 'dtr' || config.pttMethod === 'rts' ? config.pttMethod : null;
    const pttPath = pttLine ? (config.pttPort || backend.ptt_pathname || catPath) : null;

    const omitted = new Set<string>();
    const paths = new Map<string, string>();
    let ptt: { path: string; line: LineName } | null = null;
    if (pttLine && pttPath) {
      const resolved = await resolve(pttPath);
      if (resolved.kind === 'unsupported') throw androidSerialLineControlUnsupportedError(pttPath, 'ptt');
      if (resolved.kind === 'available') {
        ptt = { path: pttPath, line: pttLine };
        paths.set(pttPath, resolved.socketPath);
        omitted.add('ptt_pathname');
      }
    }

    // Mirror Hamlib's rig_open(): the PTT line on the CAT port starts released,
    // and RTS is left to the UART under hardware handshake.
    const handshake = backend.serial_handshake ?? serialConfig?.serial_handshake;
    const levels: SerialLineLevels = {};
    const dtrState = normalizeSignalState(backend.dtr_state ?? serialConfig?.dtr_state);
    const rtsState = normalizeSignalState(backend.rts_state ?? serialConfig?.rts_state);
    const pttOnCatPort = pttLine !== null && pttPath === catPath;
    if (dtrState !== 'UNSET' && !(pttOnCatPort && pttLine === 'dtr')) levels.dtr = dtrState === 'ON';
    if (rtsState !== 'UNSET' && !(pttOnCatPort && pttLine === 'rts') && handshake !== 'Hardware') {
      levels.rts = rtsState === 'ON';
    }
    let initial: { path: string; levels: SerialLineLevels } | null = null;
    if (catPath && (levels.dtr !== undefined || levels.rts !== undefined)) {
      const resolved = paths.has(catPath)
        ? { kind: 'available' as const, socketPath: paths.get(catPath)! }
        : await resolve(catPath);
      if (resolved.kind === 'available') {
        initial = { path: catPath, levels };
        paths.set(catPath, resolved.socketPath);
        omitted.add('rts_state');
        omitted.add('dtr_state');
      }
    }

    if (!ptt && !initial) return null;

    const clients = new Map<string, AndroidSerialLineControlClient>();
    try {
      for (const [path, socketPath] of paths) {
        clients.set(path, await connectOrThrow(socketPath, path));
      }
    } catch (error) {
      for (const client of clients.values()) client.destroy();
      throw error;
    }
    logger.info('Using Android serial line control', {
      pttPath: ptt?.path,
      pttLine: ptt?.line,
      initialPath: initial?.path,
      initialDtr: initial?.levels.dtr,
      initialRts: initial?.levels.rts,
    });
    return new HamlibAndroidLineControl(clients, ptt, initial, omitted);
  }

  get drivesPtt(): boolean {
    return this.ptt !== null;
  }

  get pttAsserted(): boolean {
    return this.pttAssertedState;
  }

  /** Applies the configured idle levels; call before Hamlib opens the port. */
  async applyInitialLevels(): Promise<void> {
    if (this.ptt) await this.client(this.ptt.path).set({ [this.ptt.line]: false });
    if (this.initial) await this.client(this.initial.path).set(this.initial.levels);
  }

  /** Resolves only after Android confirmed the line change. */
  async setPtt(enabled: boolean): Promise<void> {
    if (!this.ptt) throw new Error('Android line control does not own PTT');
    if (enabled) this.pttAssertedState = true;
    await this.client(this.ptt.path).set({ [this.ptt.line]: enabled });
    this.pttAssertedState = enabled;
  }

  /** Releases PTT if it may be asserted, then disconnects. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.ptt && this.pttAssertedState) {
      try {
        await this.client(this.ptt.path).set({ [this.ptt.line]: false });
        this.pttAssertedState = false;
      } catch (error) {
        // Closing the socket below still makes Android release the line.
        logger.warn('Failed to release Android PTT line before disconnect', {
          path: this.ptt.path,
          line: this.ptt.line,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await Promise.all([...this.clients.values()].map(client => client.close()));
  }

  private client(path: string): AndroidSerialLineControlClient {
    const client = this.clients.get(path);
    if (!client) throw new Error(`No Android line control client for ${path}`);
    return client;
  }
}

function normalizeSignalState(value: string | undefined): SignalState {
  const normalized = value?.trim().toUpperCase();
  return normalized === 'ON' || normalized === 'OFF' ? normalized : 'UNSET';
}

async function connectOrThrow(socketPath: string, path: string): Promise<AndroidSerialLineControlClient> {
  try {
    return await AndroidSerialLineControlClient.connect(socketPath, path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new RadioError({
      code: RadioErrorCode.DEVICE_NOT_FOUND,
      message: `Android serial line control is unavailable for ${path}: ${message}`,
      userMessage: `Serial device not found: ${path}`,
      userMessageKey: 'radio:error.serialDeviceNotFoundWithPath',
      userMessageParams: { path },
      severity: RadioErrorSeverity.ERROR,
      suggestions: [
        'radio:error.suggestion.connectRadioUsb',
        'radio:error.suggestion.refreshSerialPortList',
      ],
      cause: error,
      context: { port: path, operation: 'androidLineControl' },
    });
  }
}
