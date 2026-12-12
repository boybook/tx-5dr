import { createKeyerShortcutPreferences } from './keyerShortcutPreferences';

/** CW keyer F-key shortcut presets, stored per callsign. */
export const cwKeyerShortcutPreferences = createKeyerShortcutPreferences({
  storageKey: 'tx5dr_cw_keyer_shortcut_presets',
  eventName: 'cwKeyerShortcutChanged',
  loggerName: 'CWKeyerShortcutPrefs',
  label: 'CW keyer',
});
