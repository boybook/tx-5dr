import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  setPttType: vi.fn(),
  setConf: vi.fn(),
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

describe('HamlibConnection Android serial PTT', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.setPttType.mockResolvedValue(0);
    mockState.setConf.mockResolvedValue('0');
    mockState.open.mockResolvedValue(undefined);
    mockState.close.mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete process.env.TX5DR_RUNTIME_FLAVOR;
  });

  it('uses Hamlib CAT PTT when an Android serial profile requests RTS PTT', async () => {
    process.env.TX5DR_RUNTIME_FLAVOR = 'android-bridge';
    const connection = new HamlibRuntime();

    await connection.connect({
      type: 'serial',
      serial: {
        path: '/opt/tx5dr-data/android-dev/ttyUSB0',
        rigModel: 1035,
        backendConfig: { rig_pathname: '/opt/tx5dr-data/android-dev/ttyUSB0' },
      },
      pttMethod: 'rts',
      pttPort: '/opt/tx5dr-data/android-dev/ttyUSB0',
    }, { mode: 'control-only' });

    expect(mockState.setPttType).toHaveBeenCalledWith('RIG');
    expect(mockState.setConf).not.toHaveBeenCalledWith('ptt_pathname', expect.anything());
  });
});
