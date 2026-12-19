import { describe, expect, it, vi } from 'vitest';
import type { CapabilityState, EngineMode } from '@tx5dr/contracts';
import { ModeSplitCoordinator, type LiveSplitState } from '../ModeSplitCoordinator.js';

function createHarness(initial?: {
  engineMode?: EngineMode;
  connected?: boolean;
  transmitting?: boolean;
  generation?: number;
  liveSplit?: LiveSplitState | null;
  cachedSplit?: CapabilityState;
  setSplitEnabledResult?: boolean;
}) {
  const state = {
    engineMode: (initial?.engineMode ?? 'voice') as EngineMode,
    connected: initial?.connected ?? true,
    transmitting: initial?.transmitting ?? false,
    generation: initial?.generation ?? 1,
    liveSplit: (initial?.liveSplit !== undefined
      ? initial.liveSplit
      : { supported: true, enabled: false }) as LiveSplitState | null,
    cachedSplit: initial?.cachedSplit as CapabilityState | undefined,
    setSplitEnabledResult: initial?.setSplitEnabledResult ?? true,
  };

  const calls: string[] = [];
  const readLiveSplitState = vi.fn(async () => {
    calls.push('readLiveSplitState');
    return state.liveSplit;
  });
  const setSplitEnabled = vi.fn(async (enabled: boolean) => {
    calls.push(`setSplitEnabled:${enabled}`);
    if (!state.setSplitEnabledResult) {
      return false;
    }
    if (state.liveSplit) {
      state.liveSplit = {
        ...state.liveSplit,
        enabled,
        ...(enabled ? {} : { txFrequency: undefined }),
      };
    }
    state.cachedSplit = {
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: enabled,
      updatedAt: Date.now(),
    };
    return true;
  });
  const setSplitFrequency = vi.fn(async (txFrequency: number) => {
    calls.push(`setSplitFrequency:${txFrequency}`);
    if (state.liveSplit) {
      state.liveSplit = { ...state.liveSplit, txFrequency };
    }
  });

  const coordinator = new ModeSplitCoordinator({
    getEngineMode: () => state.engineMode,
    isRadioConnected: () => state.connected,
    isTransmitting: () => state.transmitting,
    getConnectionGeneration: () => state.generation,
    getCachedSplitState: () => state.cachedSplit,
    readLiveSplitState,
    setSplitEnabled,
    setSplitFrequency,
  });

  return { state, calls, coordinator, readLiveSplitState, setSplitEnabled, setSplitFrequency };
}

describe('ModeSplitCoordinator', () => {
  it('saves Voice Split before entering digital, disables Split immediately, and restores Split when returning to Voice', async () => {
    const h = createHarness({
      engineMode: 'voice',
      liveSplit: { supported: true, enabled: true, txFrequency: 14_200_000 },
    });

    // Voice -> Digital
    await h.coordinator.beforeModeSwitch('voice', 'digital');
    expect(h.coordinator.getSavedModeSplit('voice')).toEqual({
      enabled: true,
      txFrequency: 14_200_000,
    });
    expect(h.setSplitEnabled).toHaveBeenCalledWith(false);
    h.state.engineMode = 'digital';
    await h.coordinator.afterModeSwitch('digital', true);

    // Digital -> Voice
    h.calls.length = 0;
    await h.coordinator.beforeModeSwitch('digital', 'voice');
    h.state.engineMode = 'voice';
    // Simulate engine applying voice frequency/mode BEFORE afterModeSwitch restores Split
    h.calls.push('applyVoiceOperatingState');
    await h.coordinator.afterModeSwitch('voice', true);

    expect(h.calls).toEqual([
      'applyVoiceOperatingState',
      'setSplitEnabled:true',
      'setSplitFrequency:14200000',
    ]);
  });

  it('overwrites saved Voice Split with simplex when the user turns Split off in Voice before switching again', async () => {
    const h = createHarness({
      engineMode: 'voice',
      liveSplit: { supported: true, enabled: true, txFrequency: 14_200_000 },
    });

    await h.coordinator.beforeModeSwitch('voice', 'digital');
    h.state.engineMode = 'digital';
    await h.coordinator.afterModeSwitch('digital', true);

    await h.coordinator.beforeModeSwitch('digital', 'voice');
    h.state.engineMode = 'voice';
    await h.coordinator.afterModeSwitch('voice', true);

    // User turns Split off manually in Voice
    h.state.liveSplit = { supported: true, enabled: false };
    h.setSplitEnabled.mockClear();
    h.setSplitFrequency.mockClear();

    await h.coordinator.beforeModeSwitch('voice', 'digital');
    expect(h.coordinator.getSavedModeSplit('voice')).toEqual({ enabled: false });
    h.state.engineMode = 'digital';
    await h.coordinator.afterModeSwitch('digital', true);

    await h.coordinator.beforeModeSwitch('digital', 'voice');
    h.state.engineMode = 'voice';
    await h.coordinator.afterModeSwitch('voice', true);

    expect(h.setSplitEnabled).not.toHaveBeenCalledWith(true);
    expect(h.setSplitFrequency).not.toHaveBeenCalled();
  });

  it('clears in-memory Split snapshots on disconnect so a later session does not resurrect old Split', async () => {
    const h = createHarness({
      engineMode: 'voice',
      liveSplit: { supported: true, enabled: true, txFrequency: 7_150_000 },
    });

    await h.coordinator.beforeModeSwitch('voice', 'digital');
    h.state.engineMode = 'digital';
    await h.coordinator.afterModeSwitch('digital', true);
    expect(h.coordinator.getSavedModeSplit('voice')).toBeDefined();

    // Disconnect and reconnect
    h.coordinator.reset('radio-disconnected');
    h.state.generation = 2;
    h.setSplitEnabled.mockClear();
    h.setSplitFrequency.mockClear();

    await h.coordinator.beforeModeSwitch('digital', 'voice');
    h.state.engineMode = 'voice';
    await h.coordinator.afterModeSwitch('voice', true);

    expect(h.coordinator.getSavedModeSplit('voice')).toBeUndefined();
    expect(h.setSplitEnabled).not.toHaveBeenCalled();
    expect(h.setSplitFrequency).not.toHaveBeenCalled();
  });

  it('auto-disables Split when capability poll observes Split enabled in digital mode', async () => {
    const h = createHarness({
      engineMode: 'digital',
      liveSplit: { supported: true, enabled: true, txFrequency: 21_074_000 },
    });

    h.coordinator.handleCapabilityState({
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: true,
      updatedAt: Date.now(),
      meta: { txFrequency: 21_074_000 },
    });

    await vi.waitFor(() => {
      expect(h.setSplitEnabled).toHaveBeenCalledTimes(1);
    });
    expect(h.setSplitEnabled).toHaveBeenCalledWith(false);
  });

  it('does not spam setSplitEnabled(false) on repeated polls when the radio refuses Split writes', async () => {
    const h = createHarness({
      engineMode: 'digital',
      liveSplit: { supported: true, enabled: true, txFrequency: 21_074_000 },
      setSplitEnabledResult: false,
    });

    const splitOn: CapabilityState = {
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: true,
      updatedAt: 1,
      meta: { txFrequency: 21_074_000 },
    };

    h.coordinator.handleCapabilityState(splitOn);
    await vi.waitFor(() => {
      expect(h.setSplitEnabled).toHaveBeenCalledTimes(1);
    });

    // Repeated poll with Split still active should not retry blindly
    h.coordinator.handleCapabilityState({ ...splitOn, updatedAt: 2 });
    h.coordinator.handleCapabilityState({ ...splitOn, updatedAt: 3 });
    await Promise.resolve();
    expect(h.setSplitEnabled).toHaveBeenCalledTimes(1);

    // Once Split clears and rises again, auto-disable tries again
    h.coordinator.handleCapabilityState({ ...splitOn, value: false, updatedAt: 4 });
    h.coordinator.handleCapabilityState({ ...splitOn, value: true, updatedAt: 5 });
    await vi.waitFor(() => {
      expect(h.setSplitEnabled).toHaveBeenCalledTimes(2);
    });
  });

  it('defers auto-disabling Split until PTT finishes when observed mid-transmission in digital mode', async () => {
    const h = createHarness({
      engineMode: 'digital',
      transmitting: true,
      liveSplit: { supported: true, enabled: true, txFrequency: 14_076_000 },
    });

    h.coordinator.handleCapabilityState({
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: true,
      updatedAt: Date.now(),
      meta: { txFrequency: 14_076_000 },
    });
    await Promise.resolve();
    expect(h.setSplitEnabled).not.toHaveBeenCalled();

    // PTT finishes -> deferred simplex cleanup runs
    h.state.transmitting = false;
    h.coordinator.handlePttStateChanged(false);
    await vi.waitFor(() => {
      expect(h.setSplitEnabled).toHaveBeenCalledWith(false);
    });
  });

  it('does not auto-disable Split in voice, cw, or rtty modes', async () => {
    for (const mode of ['voice', 'cw', 'rtty'] as const) {
      const h = createHarness({
        engineMode: mode,
        liveSplit: { supported: true, enabled: true, txFrequency: 14_200_000 },
      });

      h.coordinator.handleCapabilityState({
        id: 'split_enabled',
        supported: true,
        availability: 'available',
        value: true,
        updatedAt: Date.now(),
        meta: { txFrequency: 14_200_000 },
      });
      await Promise.resolve();
      expect(h.setSplitEnabled).not.toHaveBeenCalled();
    }
  });

  it('invalidates saved snapshots automatically when connectionGeneration advances without an explicit reset', async () => {
    const h = createHarness({
      engineMode: 'voice',
      generation: 1,
      liveSplit: { supported: true, enabled: true, txFrequency: 14_210_000 },
    });

    await h.coordinator.beforeModeSwitch('voice', 'digital');
    h.state.engineMode = 'digital';
    await h.coordinator.afterModeSwitch('digital', true);
    expect(h.coordinator.getSavedModeSplit('voice')).toEqual({
      enabled: true,
      txFrequency: 14_210_000,
    });

    // Connection generation advances (e.g. reconnect / profile switch) without calling reset()
    h.state.generation = 2;
    h.setSplitEnabled.mockClear();
    h.setSplitFrequency.mockClear();

    expect(h.coordinator.getSavedModeSplit('voice')).toBeUndefined();
    await h.coordinator.beforeModeSwitch('digital', 'voice');
    h.state.engineMode = 'voice';
    await h.coordinator.afterModeSwitch('voice', true);
    expect(h.setSplitEnabled).not.toHaveBeenCalled();
    expect(h.setSplitFrequency).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent ensureDigitalSimplex calls against an in-flight auto-disable', async () => {
    let resolveWrite!: (ok: boolean) => void;
    const h = createHarness({
      engineMode: 'digital',
      liveSplit: { supported: true, enabled: true, txFrequency: 21_074_000 },
    });
    h.setSplitEnabled.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      resolveWrite = resolve;
    }));

    h.coordinator.handleCapabilityState({
      id: 'split_enabled',
      supported: true,
      availability: 'available',
      value: true,
      updatedAt: Date.now(),
      meta: { txFrequency: 21_074_000 },
    });
    const tuningEnsure = h.coordinator.ensureDigitalSimplex('digital-frequency-tune');
    expect(h.setSplitEnabled).toHaveBeenCalledTimes(1);

    resolveWrite(true);
    await expect(tuningEnsure).resolves.toBe(true);
    expect(h.setSplitEnabled).toHaveBeenCalledTimes(1);
  });
});
