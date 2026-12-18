import { describe, expect, it } from 'vitest';
import { normalizeHamlibConfig, resolveHamlibPttMethod } from '../hamlibConfigUtils.js';

describe('normalizeHamlibConfig digital mode preference', () => {
  it('normalizes a missing preference to none', () => {
    expect(normalizeHamlibConfig({ type: 'serial' }).digitalModeRadioMode).toBe('none');
  });

  it.each(['none', 'usb', 'usb-data'] as const)('preserves an explicit %s preference', (preference) => {
    expect(normalizeHamlibConfig({
      type: 'serial',
      digitalModeRadioMode: preference,
    }).digitalModeRadioMode).toBe(preference);
  });
});

describe('resolveHamlibPttMethod', () => {
  it.each(['dtr', 'rts'] as const)(
    'uses CAT PTT for an Android serial bridge when %s cannot cross the PTY boundary',
    (pttMethod) => {
      expect(resolveHamlibPttMethod(
        { type: 'serial', pttMethod },
        { runtimeFlavor: 'android-bridge' },
      )).toBe('cat');
    },
  );

  it('preserves an explicit DTR/RTS PTT method outside the Android serial bridge', () => {
    expect(resolveHamlibPttMethod(
      { type: 'serial', pttMethod: 'rts' },
      { runtimeFlavor: 'linux' },
    )).toBe('rts');
  });

  it('does not override VOX or disabled PTT', () => {
    expect(resolveHamlibPttMethod(
      { type: 'serial', pttMethod: 'vox' },
      { runtimeFlavor: 'android-bridge' },
    )).toBe('vox');
    expect(resolveHamlibPttMethod(
      { type: 'serial', pttMethod: 'none' },
      { runtimeFlavor: 'android-bridge' },
    )).toBe('none');
  });
});
