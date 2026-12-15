import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_VOICE_PTT_SHORTCUT_PRESET,
  getVoicePttShortcutPreset,
  matchesVoicePttShortcut,
  matchesVoicePttShortcutRelease,
  normalizeVoicePttShortcutPreset,
  resetVoicePttShortcutPreset,
  saveVoicePttShortcutPreset,
  VOICE_PTT_SHORTCUT_PRESETS,
  type VoicePttShortcutKeyInput,
} from '../voicePttShortcutPreferences';

const MODIFIERS = ['altKey', 'ctrlKey', 'metaKey', 'shiftKey'] as const;

function key(code: string, modifiers: Partial<Omit<VoicePttShortcutKeyInput, 'code'>> = {}): VoicePttShortcutKeyInput {
  return {
    code,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

function createStorageMock(): Storage {
  const store = new Map<string, string>();

  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('voicePttShortcutPreferences utils', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createStorageMock());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('falls back to the default shortcut when storage is empty or invalid', () => {
    expect(getVoicePttShortcutPreset()).toBe(DEFAULT_VOICE_PTT_SHORTCUT_PRESET);
    localStorage.setItem('tx5dr_voice_ptt_shortcut_preset', 'KeyA');
    expect(getVoicePttShortcutPreset()).toBe(DEFAULT_VOICE_PTT_SHORTCUT_PRESET);
    expect(normalizeVoicePttShortcutPreset('KeyA')).toBe(DEFAULT_VOICE_PTT_SHORTCUT_PRESET);
  });

  it('persists and restores configured shortcut presets', () => {
    saveVoicePttShortcutPreset('F10');
    expect(getVoicePttShortcutPreset()).toBe('F10');

    saveVoicePttShortcutPreset('Backquote');
    expect(getVoicePttShortcutPreset()).toBe('Backquote');

    saveVoicePttShortcutPreset('Home');
    expect(getVoicePttShortcutPreset()).toBe('Home');

    saveVoicePttShortcutPreset('Space');
    expect(getVoicePttShortcutPreset()).toBe('Space');
  });

  it('resets back to the default shortcut', () => {
    saveVoicePttShortcutPreset('F9');
    expect(resetVoicePttShortcutPreset()).toBe(DEFAULT_VOICE_PTT_SHORTCUT_PRESET);
    expect(getVoicePttShortcutPreset()).toBe(DEFAULT_VOICE_PTT_SHORTCUT_PRESET);
  });

  it('matches a bare press of every preset by code', () => {
    for (const preset of VOICE_PTT_SHORTCUT_PRESETS) {
      expect(matchesVoicePttShortcut(key(preset), preset)).toBe(true);
    }
    expect(matchesVoicePttShortcut(key('KeyA'), 'F8')).toBe(false);
    expect(matchesVoicePttShortcut(key('Backquote'), 'F8')).toBe(false);
  });

  it('does not match OS shortcuts such as Cmd+`, Ctrl+` or Alt+`', () => {
    expect(matchesVoicePttShortcut(key('Backquote', { metaKey: true }), 'Backquote')).toBe(false);
    expect(matchesVoicePttShortcut(key('Backquote', { ctrlKey: true }), 'Backquote')).toBe(false);
    expect(matchesVoicePttShortcut(key('Backquote', { altKey: true }), 'Backquote')).toBe(false);
    expect(matchesVoicePttShortcut(key('Backquote', { shiftKey: true }), 'Backquote')).toBe(false);
    expect(matchesVoicePttShortcut(key('Backquote', { metaKey: true, shiftKey: true }), 'Backquote')).toBe(false);
  });

  it('does not match any preset held with any modifier', () => {
    for (const preset of VOICE_PTT_SHORTCUT_PRESETS) {
      for (const modifier of MODIFIERS) {
        expect(matchesVoicePttShortcut(key(preset, { [modifier]: true }), preset)).toBe(false);
      }
    }
  });

  it('releases an accepted press even when a modifier went down meanwhile', () => {
    expect(matchesVoicePttShortcutRelease(key('Backquote'), 'Backquote', false)).toBe(true);
    expect(matchesVoicePttShortcutRelease(key('Backquote'), 'Backquote', true)).toBe(true);
    expect(matchesVoicePttShortcutRelease(key('Backquote', { metaKey: true }), 'Backquote', true)).toBe(true);
    expect(matchesVoicePttShortcutRelease(key('Backquote', { metaKey: true }), 'Backquote', false)).toBe(false);
    expect(matchesVoicePttShortcutRelease(key('KeyA'), 'Backquote', true)).toBe(false);
  });
});
