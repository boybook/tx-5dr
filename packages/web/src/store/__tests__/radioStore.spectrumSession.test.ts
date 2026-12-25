import { describe, expect, it } from 'vitest';
import { RadioConnectionStatus, type SpectrumSessionState } from '@tx5dr/contracts';
import { initialRadioState, radioReducer } from '../radioStore';

function createSessionState(overrides: Partial<SpectrumSessionState> = {}): SpectrumSessionState {
  return {
    kind: 'audio',
    sourceMode: 'baseband',
    currentRadioFrequency: 14074000,
    voice: { radioMode: 'USB', bandwidthLabel: '15000 Hz', occupiedBandwidthHz: 15000, offsetModel: 'upper' },
    ...overrides,
  } as SpectrumSessionState;
}

describe('radioReducer spectrum session state', () => {
  it('keeps the state reference when an identical session state is re-sent', () => {
    const first = radioReducer(initialRadioState, { type: 'setSpectrumSessionState', payload: createSessionState() });

    const repeated = radioReducer(first, { type: 'setSpectrumSessionState', payload: createSessionState() });

    expect(repeated).toBe(first);
  });

  it('applies a changed session state', () => {
    const first = radioReducer(initialRadioState, { type: 'setSpectrumSessionState', payload: createSessionState() });
    const payload = createSessionState({ currentRadioFrequency: 7074000 });

    const next = radioReducer(first, { type: 'setSpectrumSessionState', payload });

    expect(next.spectrumSessionState).toBe(payload);
    expect(next.currentRadioFrequency).toBe(7074000);
  });

  it('still reapplies the session frequency after another source changed it', () => {
    const first = radioReducer(initialRadioState, { type: 'setSpectrumSessionState', payload: createSessionState() });
    const moved = { ...first, currentRadioFrequency: 7074000 };

    const next = radioReducer(moved, { type: 'setSpectrumSessionState', payload: createSessionState() });

    expect(next.spectrumSessionState).toBe(first.spectrumSessionState);
    expect(next.currentRadioFrequency).toBe(14074000);
  });

  it('clears radio-sdr session state when CAT disconnects but preserves openwebrx-sdr and audio', () => {
    const radioState = radioReducer(initialRadioState, {
      type: 'setSpectrumSessionState',
      payload: createSessionState({ kind: 'radio-sdr' }),
    });
    const afterRadioDisconnect = radioReducer(radioState, {
      type: 'radioStatusUpdate',
      payload: {
        status: RadioConnectionStatus.DISCONNECTED,
        radioConnected: false,
        radioInfo: null,
        radioConfig: initialRadioState.radioConfig,
      },
    });
    expect(afterRadioDisconnect.spectrumSessionState).toBeNull();

    const openwebrxSession = createSessionState({ kind: 'openwebrx-sdr' });
    const openwebrxState = radioReducer(initialRadioState, {
      type: 'setSpectrumSessionState',
      payload: openwebrxSession,
    });
    const afterOpenWebRXRadioDisconnect = radioReducer(openwebrxState, {
      type: 'radioStatusUpdate',
      payload: {
        status: RadioConnectionStatus.NOT_CONFIGURED,
        radioConnected: false,
        radioInfo: null,
        radioConfig: initialRadioState.radioConfig,
      },
    });
    expect(afterOpenWebRXRadioDisconnect.spectrumSessionState).toBe(openwebrxSession);

    const audioSession = createSessionState({ kind: 'audio' });
    const audioState = radioReducer(initialRadioState, {
      type: 'setSpectrumSessionState',
      payload: audioSession,
    });
    const afterAudioRadioDisconnect = radioReducer(audioState, {
      type: 'radioStatusUpdate',
      payload: {
        status: RadioConnectionStatus.CONNECTION_LOST,
        radioConnected: false,
        radioInfo: null,
        radioConfig: initialRadioState.radioConfig,
      },
    });
    expect(afterAudioRadioDisconnect.spectrumSessionState).toBe(audioSession);
  });
});
