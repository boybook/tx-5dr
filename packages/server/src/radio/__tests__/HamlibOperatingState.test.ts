import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HamlibRuntime } from '../connections/hamlib/HamlibRuntime.js';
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
      prepareDigitalTx: (operators, shift) => radio.prepareDigitalTx(shift, operators),
      setPTT: (active, validate) => radio.setPTT(active, validate),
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

  it.each(['operator', 'permission', 'retune', 'other-dial'] as const)('invalidates a reviewed path on %s change', async change => {
    const { radio, start } = await connectStation();
    try {
      rig.split = true;
      await expect(start()).rejects.toThrow('unexpected-split');
      const target = { confirmationId: radio.getTxReadiness().confirmationId!, rxHz: 14_074_000, txHz: 21_074_000 };
      let allowed = true;
      expect(await radio.confirmTxPath(target, () => allowed)).toBe(true);
      if (change === 'permission') allowed = false;
      if (change === 'retune') await radio.applyOperatingState({ frequency: 7_074_000 });
      if (change === 'other-dial') rig.dials.VFOB.frequency = 21_075_000;
      await expect(start(change === 'operator' ? 'other' : 'op')).rejects.toThrow('unexpected-split');
      expect(await radio.confirmTxPath(target, () => true)).toBe(false);
      expect(rig.activations).toEqual([]);
    } finally {
      await radio.disconnect();
    }
  });

  it('refuses audio from another operator on a previously approved physical lease', async () => {
    const { radio, start, tx, playAudio } = await connectStation();
    try {
      rig.split = true;
      await expect(start()).rejects.toThrow('unexpected-split');
      const target = { confirmationId: radio.getTxReadiness().confirmationId!, rxHz: 14_074_000, txHz: 21_074_000 };
      expect(await radio.confirmTxPath(target, id => id === 'op')).toBe(true);
      const id = await start();
      const result = await tx.playAudioOnLease(id, {
        audioData: new Float32Array(12), sampleRate: 12_000, playbackKind: 'digital', operatorIds: ['other'],
      });
      expect(result.success).toBe(false);
      expect(playAudio).not.toHaveBeenCalled();
      expect(rig.ptt).toBe(false);
    } finally {
      await radio.disconnect();
    }
  });

  it('rejects a retune between path observation and PTT without a pulse', async () => {
    const { radio, tx } = await connectStation();
    try {
      await expect(tx.acquireLease({
        source: 'digital', reason: 'queued retune', operatorIds: ['op'],
        validateStart: async () => { await radio.applyOperatingState({ frequency: 7_074_000 }); },
      })).rejects.toThrow('frequency-unconfirmed');
      expect(rig.activations).toEqual([]);
      expect(tx.getSnapshot().phase).toBe('idle');
    } finally {
      await radio.disconnect();
    }
  });

  it('gates a digital lease against the independent TX dial and rechecks the approved pair', async () => {
    const { radio, start, tx } = await connectStation();
    try {
      rig.split = true;
      await expect(start()).rejects.toThrow('unexpected-split');
      expect(rig.activations).toEqual([]);
      const { confirmationId } = radio.getTxReadiness();
      const target = { confirmationId: confirmationId!, rxHz: 14_074_000, txHz: 21_074_000 };
      expect(await radio.confirmTxPath(target, () => false)).toBe(false);
      expect(await radio.confirmTxPath(target, id => id === 'op')).toBe(true);
      expect(await radio.confirmTxPath(target, () => true)).toBe(false);
      const lease = await start();
      await tx.releaseLease(lease, 'done');
      expect(rig.activations).toEqual([{ vfo: 'VFOB', frequency: 21_074_000, mode: 'USB' }]);
      await expect(start('other')).rejects.toThrow('unexpected-split');
      rig.dials.VFOB.frequency = 21_075_000;
      await expect(start()).rejects.toThrow('unexpected-split');
      expect(rig.activations).toHaveLength(1);
    } finally {
      await radio.disconnect();
    }
  });

  it('rejects an unknown Split and a failed shift without a PTT pulse, then recovers', async () => {
    const { radio, start, tx } = await connectStation();
    try {
      const split = vi.spyOn(rig, 'getSplit').mockRejectedValueOnce(new Error('Protocol error'));
      await expect(start()).rejects.toThrow('split-unknown');
      expect(radio.getTxReadiness().confirmationId).toBeUndefined();
      rig.ignoreFrequencyWrite = true;
      await expect(start('op', 681)).rejects.toThrow('TX dial offset was not applied');
      expect(rig.activations).toEqual([]);
      rig.ignoreFrequencyWrite = false;
      const lease = await start('op', 681);
      await tx.releaseLease(lease, 'done');
      expect(split).toHaveBeenCalledTimes(3);
      expect(rig.activations).toEqual([{ vfo: 'VFOA', frequency: 14_074_681, mode: 'USB' }]);
      expect(rig.dials.VFOA.frequency).toBe(14_074_000);
      expect(rig.ptt).toBe(false);
    } finally {
      await radio.disconnect();
    }
  });

  // Calibrate the observer below the TX lease. These are simulated adapter
  // calls, not assertions that an automatic frame would be allowed to key.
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

  it.each(['Feature not available', 'Feature not implemented'])('exposes manual verification when Split query is unsupported (%s), while still re-checking live', async (message) => {
    const { radio, start, tx } = await connectStation();
    try {
      const splitSpy = vi.spyOn(rig, 'getSplit').mockRejectedValue(new Error(message));
      await expect(start()).rejects.toThrow('split-unobservable');
      const readiness = radio.getTxReadiness();
      expect(readiness).toMatchObject({ state: 'blocked', reason: 'split-unobservable', rxHz: 14_074_000 });
      expect(readiness.confirmationId).toBeDefined();
      expect(readiness.txHz).toBeUndefined();

      const confirmed = await radio.confirmTxPath(
        { confirmationId: readiness.confirmationId!, rxHz: 14_074_000 },
        () => true,
      );
      expect(confirmed).toBe(true);
      expect(radio.getTxReadiness()).toMatchObject({ state: 'manual', rxHz: 14_074_000 });

      const lease = await start();
      await tx.releaseLease(lease, 'done');
      expect(rig.activations).toHaveLength(1);

      // Even after manual verification, a subsequent live read that reports Split must immediately block.
      splitSpy.mockRestore();
      rig.split = true;
      await expect(start()).rejects.toThrow('unexpected-split');
      expect(rig.activations).toHaveLength(1);
    } finally {
      await radio.disconnect();
    }
  });

  it.each(['Protocol error', 'Timeout', 'Invalid parameter', 'Command rejected'])('does not expose manual override on transient Split error (%s)', async (message) => {
    const { radio, start } = await connectStation();
    try {
      vi.spyOn(rig, 'getSplit').mockRejectedValueOnce(new Error(message));
      await expect(start()).rejects.toThrow('split-unknown');
      expect(radio.getTxReadiness()).toMatchObject({ state: 'blocked', reason: 'split-unknown', rxHz: 14_074_000 });
      expect(radio.getTxReadiness().confirmationId).toBeUndefined();
      expect(rig.activations).toEqual([]);
    } finally {
      await radio.disconnect();
    }
  });

  it('falls back across Split TX VFO candidates and preserves unexpected-split if TX frequency cannot be read', async () => {
    const { radio, start } = await connectStation();
    try {
      rig.split = true;
      const getSplitFreq = vi.spyOn(rig, 'getSplitFreq')
        .mockRejectedValueOnce(new Error('Invalid parameter'))
        .mockResolvedValueOnce(21_074_000);
      await expect(start()).rejects.toThrow('unexpected-split');
      expect(getSplitFreq).toHaveBeenCalledTimes(2);
      expect(radio.getTxReadiness()).toMatchObject({
        state: 'blocked',
        reason: 'unexpected-split',
        rxHz: 14_074_000,
        txHz: 21_074_000,
      });
      expect(radio.getTxReadiness().confirmationId).toBeDefined();

      // When all TX VFO candidates fail, keep unexpected-split (not split-unknown) without manual confirm.
      getSplitFreq.mockRejectedValue(new Error('Feature not available'));
      await expect(start()).rejects.toThrow('unexpected-split');
      expect(radio.getTxReadiness()).toMatchObject({
        state: 'blocked',
        reason: 'unexpected-split',
        rxHz: 14_074_000,
      });
      expect(radio.getTxReadiness().txHz).toBeUndefined();
      expect(radio.getTxReadiness().confirmationId).toBeUndefined();
      expect(rig.activations).toEqual([]);
    } finally {
      await radio.disconnect();
    }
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
});
