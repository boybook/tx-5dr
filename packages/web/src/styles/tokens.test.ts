// Keeps the TX-5DR tokens (read by HeroUI v3) equal to the colors HeroUI v2
// renders, so both generations show the same brand colors during migration.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { semanticColors } from '@heroui/theme';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const v2Themes = require('../../heroui-v2-themes.cjs') as Record<'light' | 'dark', { colors: Record<string, unknown> }>;
const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

function tokenBlock(selectorPattern: RegExp): Record<string, string> {
  const match = css.match(selectorPattern);
  if (!match?.[1]) throw new Error(`token block ${selectorPattern} not found`);
  const tokens: Record<string, string> = {};
  for (const [, name, value] of match[1].matchAll(/--tx-([\w-]+):\s*([^;]+);/g)) {
    tokens[name] = value.trim().toLowerCase();
  }
  return tokens;
}

const light = tokenBlock(/:root,\s*\.light\s*\{([^}]*)\}/);
const tokens = {
  light,
  // The dark block repeats only what differs; status colors are shared.
  dark: { ...light, ...tokenBlock(/\n\s*\.dark\s*\{([^}]*)\}/) },
};

type ColorScale = { DEFAULT?: string; foreground?: string; [shade: string]: string | undefined };

function v2Color(theme: 'light' | 'dark', name: string): ColorScale | string {
  const custom = v2Themes[theme].colors[name];
  const base = (semanticColors[theme] as Record<string, unknown>)[name];
  if (typeof custom === 'string') return custom;
  if (custom && typeof custom === 'object') return { ...(base as ColorScale), ...(custom as ColorScale) };
  return base as ColorScale | string;
}

function value(color: ColorScale | string, key: 'DEFAULT' | 'foreground' | string = 'DEFAULT'): string {
  const raw = typeof color === 'string' ? color : color[key];
  if (!raw) throw new Error(`missing ${key}`);
  const lower = raw.toLowerCase().replace(/\s+/g, '');
  // HeroUI writes some colors as #000/#fff shorthand.
  return /^#[0-9a-f]{3}$/.test(lower) ? `#${[...lower.slice(1)].map((c) => c + c).join('')}` : lower;
}

describe.each(['light', 'dark'] as const)('%s tokens', (theme) => {
  const t = tokens[theme];

  it('match the colors HeroUI v2 renders', () => {
    expect({
      accent: t.accent,
      'accent-foreground': t['accent-foreground'],
      background: t.background,
      foreground: t.foreground,
      surface: t.surface,
      'surface-secondary': t['surface-secondary'],
      'surface-tertiary': t['surface-tertiary'],
      muted: t.muted,
      separator: t.separator.replace(/\s+/g, ''),
      success: t.success,
      'success-foreground': t['success-foreground'],
      warning: t.warning,
      'warning-foreground': t['warning-foreground'],
      danger: t.danger,
      'danger-foreground': t['danger-foreground'],
    }).toEqual({
      accent: value(v2Color(theme, 'primary')),
      'accent-foreground': value(v2Color(theme, 'primary'), 'foreground'),
      background: value(v2Color(theme, 'background')),
      foreground: value(v2Color(theme, 'foreground')),
      surface: value(v2Color(theme, 'content1')),
      'surface-secondary': value(v2Color(theme, 'content2')),
      'surface-tertiary': value(v2Color(theme, 'content3')),
      muted: value(v2Color(theme, 'default'), '500'),
      separator: value(v2Color(theme, 'divider')),
      success: value(v2Color(theme, 'success')),
      'success-foreground': value(v2Color(theme, 'success'), 'foreground'),
      warning: value(v2Color(theme, 'warning')),
      'warning-foreground': value(v2Color(theme, 'warning'), 'foreground'),
      danger: value(v2Color(theme, 'danger')),
      'danger-foreground': value(v2Color(theme, 'danger'), 'foreground'),
    });
  });
});
