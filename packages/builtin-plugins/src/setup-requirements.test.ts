import { expect, it } from 'vitest';
import { BUILTIN_PLUGINS } from './index.js';

it.each([
  ['watched-callsign-autocall', { watchList: ['K1ABC'] }],
  ['watched-grid-autocall', { gridWatchList: ['PM95'] }],
  ['watched-novelty-autocall', { watchNewGrid: true }],
  ['autocall-idle-frequency', { autoSelectIdleFrequency: true }],
  ['scheduled-cq-autocall', { scheduledCqEnabled: true, scheduledCqIntervalEnabled: true }],
  ['scheduled-band-switcher', { bandSwitchEnabled: true, bandSwitchMode: 'rotation', rotationFrequenciesMhz: ['14.074'] }],
] as const)('%s declares a localized hint only until configured', (name, config) => {
  const { definition, locales } = BUILTIN_PLUGINS.find(entry => entry.definition.name === name)!;
  const check = definition.getSetupRequirement!;
  const hint = check({ config: {} })!;
  for (const lang of ['zh', 'en', 'ja']) expect(locales[lang]?.[hint.messageKey]).toBeTruthy();
  expect(check({ config })).toBeNull();
});

it('requires a task for schedules and accepts per-band intervals', () => {
  const check = BUILTIN_PLUGINS.find(entry => entry.definition.name === 'scheduled-cq-autocall')!.definition.getSetupRequirement!;
  const config = { scheduledCqEnabled: true, scheduledCqPerBandEnabled: true };
  expect(check({ config })).toEqual({ messageKey: 'intro.missingSchedule' });
  expect(check({ config: { ...config, scheduledCqBandIntervalSettings: { '20m': { enabled: true } } } })).toBeNull();
});

it('does not require setup for an observer with optional automation', () => {
  const { definition } = BUILTIN_PLUGINS.find(entry => entry.definition.name === 'wwa-helper')!;
  expect(definition.settingsCategory).toBe('assistant');
  expect(definition.quickSettings?.map(setting => setting.settingKey)).toEqual(['rainbowSuffix', 'showTag']);
  const ctx = { config: { autoCall: false } };
  expect(definition.isAutoCallEnabled?.(ctx)).toBe(false);
  expect(definition.getSetupRequirement?.(ctx) ?? null).toBeNull();
});
