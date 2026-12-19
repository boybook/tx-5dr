import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HamlibRuntime } from '../connections/hamlib/HamlibRuntime.js';
import { ModeSplitCoordinator } from '../ModeSplitCoordinator.js';
import { PhysicalRadioManager } from '../PhysicalRadioManager.js';
import { PhysicalTxCoordinator } from '../../transmission/PhysicalTxCoordinator.js';
import { rigProfiles, StatefulHamlibRig } from './fixtures/StatefulHamlibRig.js';

let rig: StatefulHamlibRig;

vi.mock('hamlib', () => ({
  HamLib: class {
    static getSupportedRigs() { return Object.values(rigProfiles); }
    constructor(model: number) {
      if (model !== rig.profile.rigModel) throw new Error(`Unexpected model ${model}`);
      return rig;
    }
  },
}));
vi.mock('hamlib/spectrum', () => ({
  SpectrumController: class { off() {} async stopManagedSpectrum() {} },
}));

describe('Hamlib operating-state device observations', () => {
  let connection: HamlibRuntime;

  beforeEach(() => {
    vi.useFakeTimers();
    connection = new HamlibRuntime();
  });

  afterEach(async () => {
    try {
      await connection.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  async function connect(profile: keyof typeof rigProfiles) {
    rig = new StatefulHamlibRig(rigProfiles[profile]);
    const connecting = connection.connect({
      type: 'serial', serial: { rigModel: rig.profile.rigModel, path: 'fixture-only' }, pttMethod: 'cat',
    });
    await vi.runAllTimersAsync();
    await connecting;
  }

  async function connectStation() {
    rig = new StatefulHamlibRig(rigProfiles.ft891);
    const radio = new PhysicalRadioManager({ connectionFactory: () => connection });
    const starting = radio.applyConfig({
      type: 'serial', serial: { rigModel: rig.profile.rigModel, path: 'fixture-only' }, pttMethod: 'cat',
    });
    await vi.advanceTimersByTimeAsync(1500);
    await starting;
    const playAudio = vi.fn();
    const tx = new PhysicalTxCoordinator({
      isRadioConnected: () => radio.isConnected(),
      setPTT: (active) => radio.setPTT(active),
      setTxDialOffset: shift => radio.setTxDialOffset(shift),
      clearTxDialOffset: () => radio.clearTxDialOffset(),
      playAudio, stopCurrentPlayback: vi.fn(async () => 0),
    });
    await radio.applyOperatingState({ frequency: 14_074_000 });
    const start = (operator = 'op', shift = 0) => tx.acquireLease({
      source: 'digital', operatorIds: [operator], reason: 'test frame', txDialShiftHz: shift,
    });
    return { radio, start, tx, playAudio };
  }

  it('rejects a failed Fake It dial shift without a PTT pulse, then recovers on the next lease', async () => {
    const { radio, start, tx } = await connectStation();
    try {
      rig.ignoreFrequencyWrite = true;
      await expect(start('op', 681)).rejects.toThrow('TX dial offset was not applied');
      expect(rig.activations).toEqual([]);
      rig.ignoreFrequencyWrite = false;
      const lease = await start('op', 681);
      await tx.releaseLease(lease, 'done');
      expect(rig.activations).toEqual([{ vfo: 'VFOA', frequency: 14_074_681, mode: 'USB' }]);
      expect(rig.dials.VFOA.frequency).toBe(14_074_000);
      expect(rig.ptt).toBe(false);
    } finally {
      await radio.disconnect();
    }
  });

  it('does not block a digital lease when Split is active or Split status is unsupported', async () => {
    const { radio, start, tx } = await connectStation();
    try {
      vi.spyOn(rig, 'getSplit').mockRejectedValueOnce(new Error('Feature not available'));
      const lease1 = await start();
      await tx.releaseLease(lease1, 'done');
      expect(rig.activations).toHaveLength(1);

      rig.split = true;
      const lease2 = await start();
      await tx.releaseLease(lease2, 'done');
      expect(rig.activations).toHaveLength(2);
    } finally {
      await radio.disconnect();
    }
  });

  // Calibrate the observer below the TX lease.
  it.each([
    { split: false, vfo: 'VFOA', frequency: 14_074_000 },
    { split: true, vfo: 'VFOB', frequency: 21_074_000 },
  ] as const)('observes the actual TX dial after the same RX change, split=$split', async ({ split, vfo, frequency }) => {
    await connect('ft891');
    rig.split = split;
    await connection.applyOperatingState({ frequency: 14_074_000 });
    expect(await connection.getFrequency()).toBe(14_074_000);
    expect(rig.dials.VFOB.frequency).toBe(21_074_000);
    expect(await connection.getSplitEnabled()).toBe(split);
    expect(await connection.getSplitFrequency()).toBe(split ? 21_074_000 : null);
    expect(rig.activations).toEqual([]);

    await connection.setPTT(true);
    await connection.setPTT(false);
    expect(rig.ptt).toBe(false);
    rig.dials[vfo].frequency = 7_074_000;
    expect(rig.activations).toEqual([{ vfo, frequency, mode: 'USB' }]);
  });

  it('keeps A untouched when changing mode and frequency on the current B dial', async () => {
    await connect('ftdx10');
    rig.current = 'VFOB';
    const result = await connection.applyOperatingState({ frequency: 7_030_000, mode: 'CW', options: { intent: 'cw' } });
    expect(result).toMatchObject({ targetVfo: 'VFOB', modeConfirmed: true, frequencyConfirmed: true });
    expect(rig.dials.VFOA).toEqual({ frequency: 21_074_000, mode: 'USB' });
    expect(rig.dials.VFOB).toEqual({ frequency: 7_030_000, mode: 'CW' });
  });

  it('does not collapse an explicit reverse CW request to CW', async () => {
    await connect('ftdx10');
    await connection.applyOperatingState({ frequency: 7_020_000, mode: 'CW-R', options: { intent: 'cw' } });
    expect(rig.dials.VFOA.mode).toBe('CWR');
  });

  it('returns the actual dial on an ignored shift, not the last written value', async () => {
    await connect('ft891');
    rig.ignoreFrequencyWrite = true;
    await expect(connection.writeAndReadDial(21_074_681)).resolves.toBe(21_074_000);
    rig.ignoreFrequencyWrite = false;
    await expect(connection.writeAndReadDial(21_074_681)).resolves.toBe(21_074_681);
  });

  it('does not confirm a mode which the FT-891 silently ignored', async () => {
    await connect('ft891');
    const write = vi.spyOn(rig, 'setMode').mockResolvedValueOnce(undefined);
    const result = await connection.applyOperatingState({ frequency: 7_020_000, mode: 'CW', options: { intent: 'cw' } });
    expect(write).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ frequencyConfirmed: true, observedFrequency: 7_020_000,
      modeApplied: true, modeConfirmed: false, observedMode: 'USB' });
    expect(result.targetVfo).toBeUndefined();
  });

  it.each(['USB', 'CW'])('preserves independent FT-891 TX across a requested %s mode', async mode => {
    await connect('ft891');
    rig.split = true;
    const result = await connection.applyOperatingState({ frequency: 14_020_000, mode, tolerateModeFailure: true });
    expect(rig.dials.VFOB).toEqual({ frequency: 21_074_000, mode: 'USB' });
    expect(result.frequencyApplied).toBe(true);
    expect(result.frequencyConfirmed).toBe(true);
    expect(result.modeConfirmed).toBe(mode === 'USB');
    if (mode === 'CW') expect(result.modeError).toBeDefined();
    else expect(result.modeApplied).toBe(true);
  });

  it.each([
    { ignored: false, observedFrequency: 14_074_000 },
    { ignored: true, observedFrequency: 21_074_000 },
  ])('checks readback after an acknowledged write, ignored=$ignored', async ({ ignored, observedFrequency }) => {
    await connect('ftdx10');
    rig.ignoreFrequencyWrite = ignored;
    const result = await connection.applyOperatingState({ frequency: 14_074_000 });
    expect(result).toMatchObject({ frequencyConfirmed: !ignored, observedFrequency });
    expect(rig.dials.VFOA.frequency).toBe(observedFrequency);
    expect(rig.activations).toEqual([]);
  });

  it('models the FT-891 driver mode-copy side effect independently of application policy', async () => {
    await connect('ft891');
    rig.dials.VFOB.frequency = 14_074_000;
    await rig.setMode('CW');
    expect(rig.dials.VFOB).toEqual({ frequency: 21_074_000, mode: 'CW' });
    await rig.setFrequency(7_030_000);
    expect(rig.dials.VFOB.frequency).toBe(21_074_000);
  });

  it('disables Hamlib internal C cache by default while respecting an explicit cache_timeout override', async () => {
    await connect('ft891');
    expect(rig.conf.cache_timeout).toBe('0');
    await connection.disconnect();

    rig = new StatefulHamlibRig(rigProfiles.ft891);
    const connecting = connection.connect({
      type: 'serial',
      serial: { rigModel: rig.profile.rigModel, path: 'fixture-only', backendConfig: { cache_timeout: '250' } },
      pttMethod: 'cat',
    });
    await vi.runAllTimersAsync();
    await connecting;
    expect(rig.conf.cache_timeout).toBe('250');
  });

  it('saves FT-891 CW/Voice Split, clears Split before digital mode write, and restores Split on return', async () => {
    await connect('ft891');
    rig.dials.VFOA = { frequency: 14_025_000, mode: 'CW' };
    rig.dials.VFOB = { frequency: 14_030_000, mode: 'CW' };
    rig.split = true;

    let engineMode: 'cw' | 'digital' = 'cw';
    const coordinator = new ModeSplitCoordinator({
      getEngineMode: () => engineMode,
      isRadioConnected: () => true,
      isTransmitting: () => false,
      getConnectionGeneration: () => 1,
      getCachedSplitState: () => undefined,
      readLiveSplitState: async () => {
        const enabled = await connection.getSplitEnabled();
        const txFrequency = enabled ? await connection.getSplitFrequency() : undefined;
        return { supported: true, enabled, ...(txFrequency ? { txFrequency } : {}) };
      },
      setSplitEnabled: async (enabled) => {
        await connection.setSplitEnabled(enabled);
        return true;
      },
      setSplitFrequency: async (txFrequency) => {
        await connection.setSplitFrequency(txFrequency);
      },
    });

    // CW (Split ON, TX 14.030) -> Digital (FT8 USB): disabling Split first allows FT-891 mode change
    await coordinator.beforeModeSwitch('cw', 'digital');
    expect(rig.split).toBe(false);
    engineMode = 'digital';
    const digitalResult = await connection.applyOperatingState({
      frequency: 14_074_000,
      mode: 'USB',
      options: { intent: 'digital' },
    });
    expect(digitalResult.frequencyConfirmed).toBe(true);
    expect(digitalResult.modeConfirmed).toBe(true);
    expect(rig.dials.VFOA).toEqual({ frequency: 14_074_000, mode: 'PKTUSB' });
    await coordinator.afterModeSwitch('digital', true);

    // Digital -> CW: mode change runs while Split is OFF (FT-891 overwrites VFOB), then Split + TX 14.030 are restored
    await coordinator.beforeModeSwitch('digital', 'cw');
    engineMode = 'cw';
    const cwResult = await connection.applyOperatingState({
      frequency: 14_025_000,
      mode: 'CW',
      options: { intent: 'cw' },
    });
    expect(cwResult.frequencyConfirmed).toBe(true);
    expect(cwResult.modeConfirmed).toBe(true);
    await coordinator.afterModeSwitch('cw', true);

    expect(rig.split).toBe(true);
    expect(rig.dials.VFOA).toEqual({ frequency: 14_025_000, mode: 'CW' });
    expect(rig.dials.VFOB.frequency).toBe(14_030_000);
  });
});
