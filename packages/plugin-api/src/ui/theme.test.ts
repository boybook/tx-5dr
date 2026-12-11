// The Host injects these tokens into plugin pages. Their primary colors follow
// the Host app's theme, so plugin UIs match the main window.
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { getPluginThemeTokens } from './theme.js';

const require = createRequire(import.meta.url);
const hostThemes = require('../../../web/heroui-v2-themes.cjs') as Record<
  'light' | 'dark',
  { colors: { primary: { DEFAULT: string; foreground: string } } }
>;

describe.each(['light', 'dark'] as const)('%s plugin theme', (theme) => {
  it('uses the Host primary color', () => {
    const tokens = getPluginThemeTokens(theme);
    const primary = hostThemes[theme].colors.primary;
    expect(tokens['--tx5dr-primary']?.toLowerCase()).toBe(primary.DEFAULT.toLowerCase());
    expect(tokens['--tx5dr-primary-foreground']?.toLowerCase()).toBe(primary.foreground.toLowerCase());
  });

  it('keeps every token a plain value the bridge can set', () => {
    for (const [name, value] of Object.entries(getPluginThemeTokens(theme))) {
      expect(value, name).not.toMatch(/\$\{|undefined/);
    }
  });
});
