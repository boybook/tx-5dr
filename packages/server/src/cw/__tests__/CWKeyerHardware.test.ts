import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigManager } from '../../config/config-manager.js';
import { PhysicalTxCoordinator } from '../../transmission/PhysicalTxCoordinator.js';
import { TuneToneController } from '../../radio/TuneToneController.js';
import { CWKeyerManager } from '../CWKeyerManager.js';
import { CWKeyerHardware } from '../CWKeyerHardware.js';

type SetSignals = { dtr?: boolean; rts?: boolean };

interface MockSerialPortInstance {
  path: string;
  baudRate: number;
  autoOpen: boolean;
  closed: boolean;
  open: ReturnType<typeof vi.fn<any>>;
  close: ReturnType<typeof vi.fn<any>>;
  set: ReturnType<typeof vi.fn<any>>;
  setCalls: SetSignals[];
}

const serialPortMock = vi.hoisted(() => ({
  instances: [] as MockSerialPortInstance[],
  openError: null as Error | null,
  setErrors: [] as Array<Error | null>,
  autoFlushSet: true,
  pendingSetCallbacks: [] as Array<(error?: Error | null) => void>,
}));

vi.mock('serialport', () => {
  class SerialPort {
    path: string;
    baudRate: number;
    autoOpen: boolean;
    closed = false;
    setCalls: SetSignals[] = [];

    constructor(options: { path: string; baudRate: number; autoOpen: boolean }) {
      this.path = options.path;
      this.baudRate = options.baudRate;
      this.autoOpen = options.autoOpen;
      serialPortMock.instances.push(this as unknown as MockSerialPortInstance);
    }

    open = vi.fn((callback: (error?: Error | null) => void) => {
      callback(serialPortMock.openError);
    });

    close = vi.fn((callback?: (error?: Error | null) => void) => {
      this.closed = true;
      callback?.(null);
    });

    set = vi.fn((signals: SetSignals, callback: (error?: Error | null) => void) => {
      this.setCalls.push(signals);
      const complete = (error?: Error | null) => {
        callback(error ?? serialPortMock.setErrors.shift() ?? null);
      };
      if (serialPortMock.autoFlushSet) {
        complete();
      } else {
        serialPortMock.pendingSetCallbacks.push(complete);
      }
    });
  }

  return { SerialPort };
});

function resetSerialPortMock(): void {
  serialPortMock.instances.length = 0;
  serialPortMock.openError = null;
  serialPortMock.setErrors.length = 0;
  serialPortMock.autoFlushSet = true;
  serialPortMock.pendingSetCallbacks.length = 0;
}

async function flushNextSet(error?: Error | null): Promise<void> {
  const callback = serialPortMock.pendingSetCallbacks.shift();
  if (!callback) {
    throw new Error('No pending serial port set callback');
  }
  callback(error ?? null);
  await Promise.resolve();
}

afterEach(() => {
  resetSerialPortMock();
  vi.restoreAllMocks();
});

describe('CWKeyerHardware', () => {
  it('borrows the profile key for tune while CAT text still confirms the TX meter interval', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'tx5dr-cw-tune-'));
    const config = ConfigManager.getInstance();
    vi.spyOn(config, 'getRadioConfig').mockReturnValue({
      ...config.getRadioConfig(), cwKeyPort: '/dev/cw', cwKeyMethod: 'rts', cwKeyActiveLevel: 'low',
    });
    const connection = { supportsCWMessageKeyer: () => true, sendCWMessage: vi.fn().mockResolvedValue(undefined) };
    const radio = { isConnected: () => true, getActiveConnection: () => connection };
    const setPTT = vi.fn();
    const tx = new PhysicalTxCoordinator({ isRadioConnected: radio.isConnected, setPTT, playAudio: vi.fn(), stopCurrentPlayback: vi.fn() });
    const manager = new CWKeyerManager(() => radio as never, tx);
    Object.assign(manager, { rootDir });
    const tune = new TuneToneController({
      radioManager: radio as never, physicalTxCoordinator: tx, isTransmitBusy: () => false,
      getOperatorToneHz: () => null, getRadioTune: () => null, getCWKeyer: () => manager, emitStatus: vi.fn(),
    });
    try {
      await expect(manager.openTuneKey('stale')).rejects.toThrow('busy');
      expect(serialPortMock.instances).toHaveLength(0);
      await tune.start();
      expect(tx.getSnapshot()).toMatchObject({ phase: 'active', source: 'tune-tone', pttConfirmed: true });
      expect(manager.getConfig().backend).toBe('cat');
      expect(connection.sendCWMessage).not.toHaveBeenCalled();
      const port = serialPortMock.instances[0]!;
      expect(port.path).toBe('/dev/cw');
      expect(port.setCalls).toEqual([{ rts: true, dtr: true }, { rts: false, dtr: true }]);
      await expect(manager.handleTextInput('operator', 'Operator', 'EE')).rejects.toThrow('busy');
      expect(serialPortMock.instances).toHaveLength(1);
      expect(port.closed).toBe(false);
      await tune.stop();
      expect(port.setCalls[2]).toEqual({ rts: true, dtr: true });
      expect(port.closed).toBe(true);
      expect(tx.getSnapshot().phase).toBe('idle');

      vi.useFakeTimers();
      const message = manager.handleTextInput('operator', 'Operator', 'EE');
      await vi.advanceTimersByTimeAsync(0);
      expect(connection.sendCWMessage).toHaveBeenCalledWith('EE', 20);
      expect(tx.getSnapshot()).toMatchObject({ phase: 'active', source: 'cw', pttConfirmed: true });
      await vi.advanceTimersByTimeAsync(400);
      await message;
      expect(tx.getSnapshot().phase).toBe('idle');
      expect(setPTT).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await tune.stop();
      await manager.stop();
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('permits an explicit key-up after an unconfirmed key-down', async () => {
    const hardware = new CWKeyerHardware('/dev/cw', 'dtr');
    await hardware.open();
    serialPortMock.setErrors.push(new Error('unconfirmed'));
    await expect(hardware.keyDown()).rejects.toThrow('unconfirmed');
    await hardware.keyUp();
    expect(serialPortMock.instances[0]!.setCalls.slice(-2)).toEqual([
      { dtr: true, rts: false },
      { dtr: false, rts: false },
    ]);
  });

  it('resets both DTR and RTS before marking an opened port ready', async () => {
    serialPortMock.autoFlushSet = false;
    const hardware = new CWKeyerHardware('/dev/ttyUSB-cw', 'dtr');

    const openPromise = hardware.open();

    await vi.waitFor(() => {
      expect(serialPortMock.pendingSetCallbacks).toHaveLength(1);
    });
    expect(serialPortMock.instances).toHaveLength(1);
    expect(serialPortMock.instances[0]?.setCalls).toEqual([{ rts: false, dtr: false }]);
    expect(hardware.isOpen).toBe(false);

    await flushNextSet();
    await openPromise;

    expect(hardware.isOpen).toBe(true);
  });

  it('keys only the configured control line and holds the unused line idle', async () => {
    const hardware = new CWKeyerHardware('/dev/ttyUSB-cw', 'dtr');
    await hardware.open();

    const port = serialPortMock.instances[0]!;
    port.setCalls.length = 0;

    await hardware.keyDown();
    await hardware.keyUp();

    // node-serialport fills omitted lines with high defaults, so every write
    // must carry both lines explicitly.
    expect(port.setCalls).toEqual([
      { dtr: true, rts: false },
      { dtr: false, rts: false },
    ]);
  });

  it('keeps the unused DTR line low across repeated RTS key cycles', async () => {
    const hardware = new CWKeyerHardware('/dev/ttyUSB-cw', 'rts');
    await hardware.open();

    const port = serialPortMock.instances[0]!;
    port.setCalls.length = 0;

    for (let i = 0; i < 3; i += 1) {
      await hardware.keyDown();
      await hardware.keyUp();
    }

    expect(port.setCalls).toHaveLength(6);
    expect(port.setCalls.every(call => call.dtr === false)).toBe(true);
    expect(port.setCalls.at(-1)).toEqual({ rts: false, dtr: false });
  });

  it('uses low-level key-down and high-level idle for inverted keying interfaces', async () => {
    const hardware = new CWKeyerHardware('/dev/ttyUSB-cw', 'rts', 'low');
    await hardware.open();

    const port = serialPortMock.instances[0]!;
    expect(port.setCalls).toEqual([{ rts: true, dtr: true }]);
    port.setCalls.length = 0;

    await hardware.keyDown();
    await hardware.keyUp();
    await hardware.close();

    expect(port.setCalls).toEqual([
      { rts: false, dtr: true },
      { rts: true, dtr: true },
      { rts: true, dtr: true },
    ]);
  });

  it('resets both DTR and RTS before close even when no key is down', async () => {
    const hardware = new CWKeyerHardware('/dev/ttyUSB-cw', 'rts');
    await hardware.open();

    const port = serialPortMock.instances[0]!;
    port.setCalls.length = 0;

    await hardware.close();

    expect(port.setCalls).toEqual([{ rts: false, dtr: false }]);
    expect(port.close).toHaveBeenCalledTimes(1);
    expect(hardware.isOpen).toBe(false);
    expect(hardware.isKeyDown).toBe(false);
  });

  it('retries the full idle reset once when the first reset fails', async () => {
    serialPortMock.setErrors.push(new Error('first reset failed'));
    const hardware = new CWKeyerHardware('/dev/ttyUSB-cw', 'rts');

    await hardware.open();

    const port = serialPortMock.instances[0]!;
    expect(port.setCalls).toEqual([
      { rts: false, dtr: false },
      { rts: false, dtr: false },
    ]);
    expect(hardware.isOpen).toBe(true);
  });

  it('closes best-effort and rejects when the open-time reset retry also fails', async () => {
    serialPortMock.setErrors.push(new Error('first reset failed'), new Error('retry failed'));
    const hardware = new CWKeyerHardware('/dev/ttyUSB-cw', 'dtr');

    await expect(hardware.open()).rejects.toThrow(
      'Failed to reset CW key port /dev/ttyUSB-cw: Failed to release DTR line after retry: retry failed (first attempt: first reset failed)',
    );

    const port = serialPortMock.instances[0]!;
    expect(port.setCalls).toEqual([
      { rts: false, dtr: false },
      { rts: false, dtr: false },
    ]);
    expect(port.close).toHaveBeenCalledTimes(1);
    expect(hardware.isOpen).toBe(false);
    expect(hardware.isKeyDown).toBe(false);
  });
});
