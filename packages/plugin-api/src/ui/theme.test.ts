// The Host injects these tokens into plugin pages. Their primary colors follow
// the Host app's accent token, so plugin UIs match the main window.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getPluginThemeTokens } from './theme.js';

const hostTokens = readFileSync(new URL('../../../web/src/styles/tokens.css', import.meta.url), 'utf8');

function hostToken(theme: 'light' | 'dark', name: string): string {
  const block = theme === 'light'
    ? hostTokens.match(/:root,\s*\.light\s*\{([^}]*)\}/)?.[1]
    : hostTokens.match(/\n\s*\.dark\s*\{([^}]*)\}/)?.[1];
  const value = block?.match(new RegExp(`--tx-${name}:\\s*([^;]+);`))?.[1];
  if (!value) throw new Error(`Host token --tx-${name} (${theme}) not found`);
  return value.trim().toLowerCase();
}

describe.each(['light', 'dark'] as const)('%s plugin theme', (theme) => {
  it('uses the Host accent as its primary color', () => {
    const tokens = getPluginThemeTokens(theme);
    expect(tokens['--tx5dr-primary']?.toLowerCase()).toBe(hostToken(theme, 'accent'));
    expect(tokens['--tx5dr-primary-foreground']?.toLowerCase()).toBe(hostToken(theme, 'accent-foreground'));
  });

  it('keeps every token a plain value the bridge can set', () => {
    for (const [name, value] of Object.entries(getPluginThemeTokens(theme))) {
      expect(value, name).not.toMatch(/\$\{|undefined/);
    }
  });
});
