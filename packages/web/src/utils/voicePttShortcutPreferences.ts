import { createLogger } from './logger';

const logger = createLogger('VoicePttShortcutPrefs');

const STORAGE_KEY = 'tx5dr_voice_ptt_shortcut_preset';

export const VOICE_PTT_SHORTCUT_CHANGED_EVENT = 'voicePttShortcutChanged';

export const VOICE_PTT_SHORTCUT_PRESETS = [
  'Backquote',
  'Space',
  'Home',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
] as const;

export type VoicePttShortcutPreset = typeof VOICE_PTT_SHORTCUT_PRESETS[number];

export const DEFAULT_VOICE_PTT_SHORTCUT_PRESET: VoicePttShortcutPreset = 'Backquote';

function getStorage(): Storage | null {
  if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
    return null;
  }

  return globalThis.localStorage ?? null;
}

export function isVoicePttShortcutPreset(value: unknown): value is VoicePttShortcutPreset {
  return typeof value === 'string'
    && (VOICE_PTT_SHORTCUT_PRESETS as readonly string[]).includes(value);
}

export function normalizeVoicePttShortcutPreset(value: unknown): VoicePttShortcutPreset {
  if (isVoicePttShortcutPreset(value)) {
    return value;
  }

  return DEFAULT_VOICE_PTT_SHORTCUT_PRESET;
}

/**
 * The key fields every Voice PTT shortcut source carries: window keyboard
 * events, keys forwarded from plugin iframes, and desktop-shell commands.
 */
export interface VoicePttShortcutKeyInput {
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export function hasVoicePttShortcutModifier(input: VoicePttShortcutKeyInput): boolean {
  return input.altKey || input.ctrlKey || input.metaKey || input.shiftKey;
}

/**
 * Whether a keydown may toggle Voice PTT. Presets are bare keys, so a key held
 * with any modifier is somebody else's shortcut (for example Cmd+` cycles
 * windows on macOS) and must neither key the transmitter nor be suppressed.
 */
export function matchesVoicePttShortcut(
  input: VoicePttShortcutKeyInput,
  preset: VoicePttShortcutPreset,
): boolean {
  return input.code === preset && !hasVoicePttShortcutModifier(input);
}

/**
 * Whether a keyup ends the current shortcut press. A modifier pressed while the
 * shortcut key is held must not strand the press guard, so the release of an
 * accepted press matches with modifiers; otherwise the same rule as keydown.
 */
export function matchesVoicePttShortcutRelease(
  input: VoicePttShortcutKeyInput,
  preset: VoicePttShortcutPreset,
  pressActive: boolean,
): boolean {
  return input.code === preset && (pressActive || !hasVoicePttShortcutModifier(input));
}

export function getVoicePttShortcutPreset(): VoicePttShortcutPreset {
  const storage = getStorage();
  if (!storage) {
    return DEFAULT_VOICE_PTT_SHORTCUT_PRESET;
  }

  try {
    return normalizeVoicePttShortcutPreset(storage.getItem(STORAGE_KEY));
  } catch (error) {
    logger.warn('Failed to read voice PTT shortcut preference', error);
    return DEFAULT_VOICE_PTT_SHORTCUT_PRESET;
  }
}

export function saveVoicePttShortcutPreset(preset: VoicePttShortcutPreset): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(STORAGE_KEY, preset);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<VoicePttShortcutPreset>(
        VOICE_PTT_SHORTCUT_CHANGED_EVENT,
        { detail: preset }
      ));
    }
  } catch (error) {
    logger.error('Failed to save voice PTT shortcut preference', error);
  }
}

export function resetVoicePttShortcutPreset(): VoicePttShortcutPreset {
  const storage = getStorage();
  if (storage) {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch (error) {
      logger.error('Failed to reset voice PTT shortcut preference', error);
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<VoicePttShortcutPreset>(
      VOICE_PTT_SHORTCUT_CHANGED_EVENT,
      { detail: DEFAULT_VOICE_PTT_SHORTCUT_PRESET }
    ));
  }

  return DEFAULT_VOICE_PTT_SHORTCUT_PRESET;
}
