import { expect, it } from 'vitest';
import { cqHighlightPlugin, cqHighlightLocales } from './index.js';

it('defines opt-in presentation only, without command or decision hooks', () => {
  expect(cqHighlightPlugin.permissions).toEqual([]);
  expect(cqHighlightPlugin.hooks).toBeUndefined();
  expect(cqHighlightPlugin.settings?.enabled.default).toBe(false);
  expect(cqHighlightPlugin.messageHighlightRules?.[0]).toMatchObject({
    match: { messageTypes: ['cq'] }, enabledSetting: 'enabled', colorSetting: 'color', effectSetting: 'effect',
  });
  for (const locale of Object.values(cqHighlightLocales)) {
    expect(Object.keys(locale).sort()).toEqual(Object.keys(cqHighlightLocales.en).sort());
  }
});
