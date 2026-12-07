export const SHORTCUT_ACTION_IDS = [
  'toggle-current-operator-tx',
  'halt-current-operator-tx',
  'select-tx-1',
  'select-tx-2',
  'select-tx-3',
  'select-tx-4',
  'select-tx-5',
  'select-tx-6',
  'start-monitoring',
  'stop-monitoring',
  'cycle-operator-next',
  'cycle-operator-previous',
  'reset-current-operator-to-cq',
  'force-stop-all-transmission',
  'run-tuner-tune',
  'toggle-tuner-switch',
] as const;

export type ShortcutActionId = typeof SHORTCUT_ACTION_IDS[number];

export interface ShortcutBinding {
  code: string;
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  enabled: boolean;
  label: string;
}

export type ShortcutConfig = Record<ShortcutActionId, ShortcutBinding>;

export interface ShortcutToggles {
  enabled: boolean;
  globalEnabled: boolean;
}

export function isShortcutActionId(value: unknown): value is ShortcutActionId {
  return typeof value === 'string' && (SHORTCUT_ACTION_IDS as readonly string[]).includes(value);
}

export function createDefaultShortcutToggles(): ShortcutToggles {
  return { enabled: true, globalEnabled: true };
}

export function normalizeShortcutToggles(value: unknown): ShortcutToggles {
  const defaults = createDefaultShortcutToggles();
  if (!value || typeof value !== 'object') return defaults;
  const raw = value as Partial<ShortcutToggles>;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    globalEnabled: typeof raw.globalEnabled === 'boolean' ? raw.globalEnabled : defaults.globalEnabled,
  };
}

export function keyFromShortcutCode(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  const map: Record<string, string> = {
    Space: 'Space',
    Escape: 'Escape',
    Tab: 'Tab',
    Enter: 'Enter',
    Backspace: 'Backspace',
    Delete: 'Delete',
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
  };
  return map[code] ?? code;
}

export function formatShortcutBinding(binding: ShortcutBinding): string {
  const parts: string[] = [];
  if (binding.ctrlKey) parts.push('Ctrl');
  if (binding.altKey) parts.push('Alt');
  if (binding.shiftKey) parts.push('Shift');
  if (binding.metaKey) parts.push('Meta');
  parts.push(binding.key || keyFromShortcutCode(binding.code));
  return parts.join('+');
}

function createShortcutBinding(input: Partial<ShortcutBinding> & { code: string }): ShortcutBinding {
  const binding: ShortcutBinding = {
    code: input.code,
    key: input.key ?? keyFromShortcutCode(input.code),
    altKey: input.altKey ?? false,
    ctrlKey: input.ctrlKey ?? false,
    metaKey: input.metaKey ?? false,
    shiftKey: input.shiftKey ?? false,
    enabled: input.enabled ?? true,
    label: '',
  };
  binding.label = input.label || formatShortcutBinding(binding);
  return binding;
}

function createDisabledShortcutBinding(): ShortcutBinding {
  return {
    code: '',
    key: '',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    enabled: false,
    label: '',
  };
}

export function createDefaultShortcutConfig(): ShortcutConfig {
  return {
    'toggle-current-operator-tx': createShortcutBinding({ code: 'KeyN', key: 'N', altKey: true }),
    'halt-current-operator-tx': createShortcutBinding({ code: 'KeyH', key: 'H', altKey: true }),
    'select-tx-1': createShortcutBinding({ code: 'Digit1', key: '1', altKey: true }),
    'select-tx-2': createShortcutBinding({ code: 'Digit2', key: '2', altKey: true }),
    'select-tx-3': createShortcutBinding({ code: 'Digit3', key: '3', altKey: true }),
    'select-tx-4': createShortcutBinding({ code: 'Digit4', key: '4', altKey: true }),
    'select-tx-5': createShortcutBinding({ code: 'Digit5', key: '5', altKey: true }),
    'select-tx-6': createShortcutBinding({ code: 'Digit6', key: '6', altKey: true }),
    'start-monitoring': createShortcutBinding({ code: 'KeyM', key: 'M', altKey: true }),
    'stop-monitoring': createShortcutBinding({ code: 'KeyS', key: 'S', altKey: true }),
    'cycle-operator-next': createShortcutBinding({ code: 'KeyO', key: 'O', altKey: true }),
    'cycle-operator-previous': createDisabledShortcutBinding(),
    'reset-current-operator-to-cq': createDisabledShortcutBinding(),
    'force-stop-all-transmission': createDisabledShortcutBinding(),
    'run-tuner-tune': createDisabledShortcutBinding(),
    'toggle-tuner-switch': createDisabledShortcutBinding(),
  };
}

export function normalizeShortcutBinding(value: unknown, fallback: ShortcutBinding): ShortcutBinding {
  if (!value || typeof value !== 'object') return { ...fallback };
  const raw = value as Partial<ShortcutBinding>;
  const code = typeof raw.code === 'string' ? raw.code.trim() : '';
  if (!code) return createDisabledShortcutBinding();
  const binding: ShortcutBinding = {
    code,
    key: typeof raw.key === 'string' && raw.key.trim() ? raw.key.trim() : keyFromShortcutCode(code),
    altKey: Boolean(raw.altKey),
    ctrlKey: Boolean(raw.ctrlKey),
    metaKey: Boolean(raw.metaKey),
    shiftKey: Boolean(raw.shiftKey),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    label: '',
  };
  binding.label = formatShortcutBinding(binding);
  return binding;
}

export function normalizeShortcutConfig(value: unknown): ShortcutConfig {
  const defaults = createDefaultShortcutConfig();
  if (!value || typeof value !== 'object') return defaults;
  const raw = value as Partial<Record<ShortcutActionId, unknown>>;
  const result = { ...defaults };
  for (const actionId of SHORTCUT_ACTION_IDS) {
    result[actionId] = normalizeShortcutBinding(raw[actionId], defaults[actionId]);
  }
  return result;
}

export function shortcutBindingToAccelerator(binding: ShortcutBinding): string | null {
  if (!binding.enabled || !binding.code) return null;
  const key = acceleratorKeyFromShortcutCode(binding.code);
  if (!key) return null;
  const parts: string[] = [];
  if (binding.ctrlKey) parts.push('Control');
  if (binding.altKey) parts.push('Alt');
  if (binding.shiftKey) parts.push('Shift');
  if (binding.metaKey) parts.push('Super');
  parts.push(key);
  return parts.join('+');
}

function acceleratorKeyFromShortcutCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code;
  if (/^Digit[0-9]$/.test(code)) return code;
  if (/^Numpad[0-9]$/.test(code)) return code;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  const passthrough = new Set([
    'Space',
    'Escape',
    'Tab',
    'Enter',
    'Backspace',
    'Delete',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Backquote',
    'Minus',
    'Equal',
    'BracketLeft',
    'BracketRight',
    'Backslash',
    'Semicolon',
    'Quote',
    'Comma',
    'Period',
    'Slash',
    'Home',
    'End',
    'PageUp',
    'PageDown',
  ]);
  return passthrough.has(code) ? code : null;
}
