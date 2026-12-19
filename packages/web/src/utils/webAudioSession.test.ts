import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  holdCaptureAudioSession,
  holdPlaybackAudioSession,
  releaseCaptureAudioSession,
  releasePlaybackAudioSession,
  resetAudioSessionHoldsForTests,
  resolveAudioSessionType,
} from './webAudioSession';

const originalNavigator = globalThis.navigator;

function installAudioSession(initial = 'auto') {
  const session = { type: initial };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { audioSession: session },
  });
  return session;
}

beforeEach(() => resetAudioSessionHoldsForTests());

afterEach(() => {
  resetAudioSessionHoldsForTests();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
});

describe('webAudioSession', () => {
  it('prefers playback only while nothing captures', () => {
    expect(resolveAudioSessionType(false, false)).toBe('auto');
    expect(resolveAudioSessionType(true, false)).toBe('playback');
    expect(resolveAudioSessionType(true, true)).toBe('auto');
    expect(resolveAudioSessionType(false, true)).toBe('auto');
  });

  it('returns monitor playback to the speaker after a microphone probe', () => {
    // WebKit leaves play-and-record behind after a capture.
    const session = installAudioSession('play-and-record');
    holdPlaybackAudioSession('monitor:radio');
    expect(session.type).toBe('playback');

    holdCaptureAudioSession('probe');
    expect(session.type).toBe('auto');
    session.type = 'play-and-record';
    releaseCaptureAudioSession('probe');
    expect(session.type).toBe('playback');

    releasePlaybackAudioSession('monitor:radio');
    expect(session.type).toBe('auto');
  });

  it('keeps playback while another playback hold remains', () => {
    const session = installAudioSession();
    holdPlaybackAudioSession('monitor:radio');
    holdPlaybackAudioSession('voice-keyer-preview');
    releasePlaybackAudioSession('voice-keyer-preview');
    expect(session.type).toBe('playback');
  });

  it('does nothing without the Audio Session API', () => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    expect(() => holdPlaybackAudioSession('monitor:radio')).not.toThrow();
  });
});
