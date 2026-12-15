// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceCaptureController } from '../../../hooks/useVoiceCaptureController';
import { createPluginIframeKeyboardEvent } from '../../../utils/pluginIframeKeyboardEvents';

const mocks = vi.hoisted(() => {
  const requestVoicePTT = vi.fn();
  const releaseVoicePTT = vi.fn();
  // One stable connection: a new radioService per render would run the
  // component's unmount cleanup and cancel the press.
  const connection = {
    state: { isConnected: true, radioService: { requestVoicePTT, releaseVoicePTT } },
  };
  return { requestVoicePTT, releaseVoicePTT, connection };
});

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../store/authStore', () => ({
  useAuth: () => ({ state: { authEnabled: false, role: 'admin' } }),
  useHasMinRole: () => true,
}));
vi.mock('../../../store/radioStore', () => ({
  useConnection: () => mocks.connection,
  useCurrentOperatorId: () => ({ currentOperatorId: 'operator-1' }),
  usePTTState: () => ({ voicePttLock: null }),
}));

import { VoicePTTButton } from '../VoicePTTButton';

function createController(): VoiceCaptureController {
  return {
    captureState: 'idle',
    preferredTransport: 'webrtc',
    activeTransport: null,
    participantIdentity: 'participant-1',
    isPTTActive: false,
    txBufferPreference: 'auto',
    resolvedTxBufferPolicy: {},
    activeTxBufferPolicy: null,
    audioCodecPreference: 'auto',
    activeAudioCodecPolicy: null,
    getInputLevel: () => 0,
    getDiagnostics: () => null,
    startFromGesture: vi.fn(async () => 'participant-1'),
    switchTransportFromGesture: vi.fn(async () => {}),
    setPreferredTransport: vi.fn(),
    setTxBufferPreference: vi.fn(),
    setAudioCodecPreference: vi.fn(),
    setPTTActive: vi.fn(),
    stop: vi.fn(),
  } as unknown as VoiceCaptureController;
}

function pressKey(type: 'keydown' | 'keyup', init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

let controller: VoiceCaptureController;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  controller = createController();
  render(<VoicePTTButton voiceCaptureController={controller} />);
});

afterEach(() => {
  cleanup();
});

describe('VoicePTTButton keyboard shortcut', () => {
  it.each([
    ['Cmd', { metaKey: true }],
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Shift', { shiftKey: true }],
  ])('ignores %s+` and leaves the OS shortcut alone', async (_label, modifiers) => {
    const down = pressKey('keydown', { code: 'Backquote', key: '`', ...modifiers });
    const up = pressKey('keyup', { code: 'Backquote', key: '`', ...modifiers });

    expect(down.defaultPrevented).toBe(false);
    expect(up.defaultPrevented).toBe(false);
    await Promise.resolve();
    expect(controller.startFromGesture).not.toHaveBeenCalled();
    expect(mocks.requestVoicePTT).not.toHaveBeenCalled();
  });

  it('toggles PTT on a bare ` press', async () => {
    const down = pressKey('keydown', { code: 'Backquote', key: '`' });
    pressKey('keyup', { code: 'Backquote', key: '`' });

    expect(down.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(mocks.requestVoicePTT).toHaveBeenCalledWith('participant-1', 'operator-1');
    });
  });

  it('ignores a modified ` forwarded from a plugin iframe', async () => {
    const event = createPluginIframeKeyboardEvent({
      type: 'keydown',
      code: 'Backquote',
      key: '`',
      repeat: false,
      altKey: false,
      ctrlKey: false,
      metaKey: true,
      shiftKey: false,
    });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    await Promise.resolve();
    expect(controller.startFromGesture).not.toHaveBeenCalled();
  });
});
