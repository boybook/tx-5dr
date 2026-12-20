import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RadioConnectionState, type RadioConnectionConfig } from '../connections/IRadioConnection.js';
import { RadioErrorCode } from '../../utils/errors/RadioError.js';
import { startFakeAndroidLineControl, waitUntil, type FakeAndroidLineControl } from './fakeAndroidLineControl.js';

const mockState = vi.hoisted(() => ({
  calls: [] as string[],
  setPttType: vi.fn(),
  setConf: vi.fn(),
  setPtt: vi.fn(),
  getPtt: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
}));

vi.mock('hamlib', () => ({
  HamLib: class {
    static getSupportedRigs() { return []; }
    static getConfigSchemaForModel() { return []; }
    static getPortCapsForModel() { return { portType: 'serial' }; }

    setPttType = mockState.setPttType;
    setConf = mockState.setConf;
    setPtt = mockState.setPtt;
    getPtt = mockState.getPtt;
    open = mockState.open;
    close = mockState.close;
  },
}));

vi.mock('hamlib/spectrum', () => ({
  SpectrumController: class {
    configureSpectrum = vi.fn();
    getSpectrumSupportSummary = vi.fn(async () => ({ supported: false, capabilities: null }));
    getSpectrumDisplayState = vi.fn(() => ({ mode: 'off', spanHz: null, edgeLowHz: null, edgeHighHz: null, supportedSpans: [], supportsFixedEdges: false, supportsEdgeSlotSelection: false }));
    startManagedSpectrum = vi.fn();
    stopManagedSpectrum = vi.fn();
  },
}));

import { HamlibRuntime } from '../connections/hamlib/HamlibRuntime.js';

let fake: FakeAndroidLineControl | null = null;
const previousDevicesFile = process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE;

async function useFake(options?: Parameters<typeof startFakeAndroidLineControl>[0]): Promise<FakeAndroidLineControl> {
  fake = await startFakeAndroidLineControl(options);
  process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE = fake.devicesFile;
  return fake;
}

function serialConfig(
  path: string,
  overrides: Partial<RadioConnectionConfig> = {},
  backendConfig: Record<string, string> = {},
): RadioConnectionConfig {
  return {
    type: 'serial',
    serial: { path, rigModel: 1035, backendConfig: { rig_pathname: path, ...backendConfig } },
    pttMethod: 'rts',
    ...overrides,
  };
}

/** Opens the link like a full connect would, without CAT bootstrap reads. */
async function connect(config: RadioConnectionConfig): Promise<HamlibRuntime> {
  const connection = new HamlibRuntime();
  await connection.connect(config, { mode: 'control-only' });
  (connection as unknown as { state: RadioConnectionState }).state = RadioConnectionState.CONNECTED;
  return connection;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockState.calls.length = 0;
  mockState.setPttType.mockResolvedValue(0);
  mockState.setConf.mockImplementation(async (param: string, value: string) => {
    mockState.calls.push(`setConf ${param}=${value}`);
    return '0';
  });
  mockState.open.mockImplementation(async () => { mockState.calls.push('open'); });
  mockState.close.mockResolvedValue(undefined);
  mockState.setPtt.mockResolvedValue(0);
  mockState.getPtt.mockResolvedValue(false);
});

afterEach(async () => {
  if (previousDevicesFile === undefined) delete process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE;
  else process.env.TX5DR_ANDROID_SERIAL_DEVICES_FILE = previousDevicesFile;
  await fake?.close();
  fake = null;
});

describe('HamlibRuntime on an Android-bridged serial port', () => {
  it.each(['rts', 'dtr'] as const)('keys %s PTT through line control instead of Hamlib ioctls', async (method) => {
    const android = await useFake();
    const connection = await connect(serialConfig(android.portPath, { pttMethod: method }));

    expect(mockState.setPttType).toHaveBeenCalledWith('NONE');
    expect(mockState.setConf).not.toHaveBeenCalledWith('ptt_pathname', expect.anything());

    await connection.setPTT(true);
    expect(android.levels[method]).toBe(true);
    await expect(connection.getPTT()).resolves.toBe(true);
    await connection.setPTT(false);
    expect(android.levels[method]).toBe(false);
    await expect(connection.getPTT()).resolves.toBe(false);
    expect(mockState.setPtt).not.toHaveBeenCalled();
    expect(mockState.getPtt).not.toHaveBeenCalled();

    await connection.disconnect('test');
    await waitUntil(() => android.clientCount() === 0);
  });

  it('applies the configured initial line levels before Hamlib opens the port', async () => {
    const android = await useFake();
    let writesWhenOpened = -1;
    mockState.open.mockImplementation(async () => { writesWhenOpened = android.writes.length; });
    const connection = await connect(serialConfig(
      android.portPath,
      { pttMethod: 'rts' },
      { dtr_state: 'ON', rts_state: 'ON' },
    ));
    expect(writesWhenOpened).toBe(2);

    // RTS is the PTT line, so it starts released; DTR powers the interface.
    expect(android.writes).toEqual([
      { rts: false, source: 'client' },
      { dtr: true, source: 'client' },
    ]);
    expect(mockState.calls.some(call => call.startsWith('setConf dtr_state') || call.startsWith('setConf rts_state'))).toBe(false);

    await connection.disconnect('test');
    // Disconnecting releases DTR like closing a tty with HUPCL.
    await waitUntil(() => android.writes.at(-1)?.source === 'release');
    expect(android.writes.at(-1)).toEqual({ dtr: false, source: 'release' });
  });

  it('applies initial levels with CAT PTT and leaves PTT to Hamlib', async () => {
    const android = await useFake();
    const connection = await connect(serialConfig(android.portPath, { pttMethod: 'cat' }, { rts_state: 'OFF', dtr_state: 'ON' }));

    expect(mockState.setPttType).toHaveBeenCalledWith('RIG');
    expect(android.writes).toEqual([{ dtr: true, rts: false, source: 'client' }]);
    await connection.setPTT(true);
    expect(mockState.setPtt).toHaveBeenCalledWith(true);
    await connection.disconnect('test');
  });

  it('releases an asserted PTT line when the connection closes', async () => {
    const android = await useFake();
    const connection = await connect(serialConfig(android.portPath, { pttMethod: 'rts' }));
    await connection.setPTT(true);

    await connection.disconnect('test');
    expect(android.levels.rts).toBe(false);
    expect(android.writes.filter(write => write.rts === false).length).toBeGreaterThanOrEqual(2);
  });

  it('reports a PTT release the Android app could not confirm as a release failure', async () => {
    const android = await useFake();
    const connection = await connect(serialConfig(android.portPath, { pttMethod: 'rts' }));
    await connection.setPTT(true);
    android.failNextSet('USB control transfer failed');

    await expect(connection.setPTT(false)).rejects.toMatchObject({ code: RadioErrorCode.PTT_RELEASE_FAILED });
    await connection.disconnect('test');
    expect(android.levels.rts).toBe(false);
  });

  it('refuses DTR/RTS PTT on an Android app without line control', async () => {
    const android = await useFake({ lineControl: false });
    const connection = new HamlibRuntime();

    await expect(connection.connect(serialConfig(android.portPath, { pttMethod: 'rts' }), { mode: 'control-only' }))
      .rejects.toMatchObject({ userMessageKey: 'radio:error.androidSerialLineControlUnsupported' });
    expect(mockState.open).not.toHaveBeenCalled();
  });

  it('leaves Hamlib unchanged on an Android app without line control when PTT is CAT', async () => {
    const android = await useFake({ lineControl: false });
    const connection = await connect(serialConfig(android.portPath, { pttMethod: 'cat' }, { rts_state: 'ON' }));

    expect(mockState.setPttType).toHaveBeenCalledWith('RIG');
    expect(mockState.setConf).toHaveBeenCalledWith('rts_state', 'ON');
    expect(android.requests).toEqual([]);
    await connection.disconnect('test');
  });

  it('keeps Hamlib DTR/RTS PTT for serial ports outside the Android bridge', async () => {
    const android = await useFake();
    const connection = await connect(serialConfig('/dev/ttyUSB0', { pttMethod: 'rts' }));

    expect(mockState.setPttType).toHaveBeenCalledWith('RTS');
    expect(mockState.setConf).toHaveBeenCalledWith('ptt_pathname', '/dev/ttyUSB0');
    await connection.setPTT(true);
    expect(mockState.setPtt).toHaveBeenCalledWith(true);
    expect(android.requests).toEqual([]);
    await connection.disconnect('test');
  });
});
