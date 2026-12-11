import { describe, expect, it, vi } from 'vitest';
import { SLOT_PACKS_RESET_ON_CLEAR_FEATURE } from '@tx5dr/contracts';
import { createRadioEventMap } from '../radio/createEventMap';

vi.mock('@tx5dr/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tx5dr/core')>()),
  api: { getProfiles: vi.fn().mockRejectedValue(new Error('not under test')) },
}));

function createEvents() {
  const slotPacksDispatch = vi.fn();
  // Only the frequency, reset and handshake handlers are exercised here.
  const events = createRadioEventMap({
    radioDispatch: vi.fn(),
    slotPacksDispatch,
    connectionDispatch: vi.fn(),
    setSelectedOperatorId: vi.fn(),
    radioService: { getSystemStatus: vi.fn(), subscribeSpectrum: vi.fn(), setClientEnabledOperators: vi.fn() },
    radioServiceRef: { current: null },
    radioStateRef: { current: { subscribedSpectrumKind: null } },
    spectrumNegotiation: { applyProfileDrivenSpectrumNegotiation: vi.fn() },
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as Parameters<typeof createRadioEventMap>[0]);
  const clears = () => slotPacksDispatch.mock.calls.filter(([action]) => action.type === 'CLEAR_DATA').length;
  return { events, slotPacksDispatch, clears };
}

const frequencyState = { frequency: 14_074_000, mode: 'FT8', band: '20m', description: '20m FT8', radioConnected: true };

describe('slot history clears', () => {
  it('keeps slot history on frequency events from a server that announces its clears', () => {
    const { events, slotPacksDispatch, clears } = createEvents();
    void events.handshakeComplete({ supportedFeatures: [SLOT_PACKS_RESET_ON_CLEAR_FEATURE] });

    events.frequencyChanged(frequencyState);
    expect(clears()).toBe(0);

    // The server's clear arrives as an empty replacement history.
    events.slotPacksReset({ phase: 'start' });
    events.slotPacksReset({ phase: 'complete' });
    expect(slotPacksDispatch).toHaveBeenCalledWith({ type: 'beginSync' });
    expect(slotPacksDispatch).toHaveBeenCalledWith({ type: 'commitSync' });
  });

  it('still clears on frequency events from a server without the feature', () => {
    const { events, clears } = createEvents();
    void events.handshakeComplete({ supportedFeatures: ['handshakeProtocol'] });

    events.frequencyChanged(frequencyState);

    expect(clears()).toBe(1);
  });
});
