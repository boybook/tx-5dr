import { DEFAULT_DISPLAY_SETTINGS } from '../../../../utils/displayNotificationSettings';
import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DecodeText } from '../DecodeText';
import { readable, resolvePaint, slotPaint, tagPaint } from '../decodePaint';

it.each(['light', 'dark'] as const)('keeps rainbow text and safe solid fallback in %s mode', theme => {
  expect(resolvePaint({ color: 'rainbow' }, theme).ink?.backgroundImage).toContain('linear-gradient');
  const contrast = resolvePaint({ backgroundColor: '#ffffff', color: '#ffffff' }, theme);
  expect(contrast.box.color).toBe('#000000');
  const tag = tagPaint({ callsign: 'BA7CK', label: 'DX', variant: 'outline',
    style: { color: { light: '#111111', dark: '#eeeeee' }, borderColor: 'rainbow' } }, theme);
  expect(tag.box.background).toContain('border-box');
  expect(tag.box.color).toBe(theme === 'light' ? '#111111' : '#eeeeee');
});

it('retains the original text with overlapping styles and honors explicit false', () => {
  const html = renderToStaticMarkup(<DecodeText theme="light" text="CQ 8A1WWA OI33" effects={{ spans: [
    { range: { start: 6, end: 9 }, style: { color: 'rainbow', underline: false } },
    { range: { start: 3, end: 9 }, style: { fontWeight: 'bold', underline: true } },
  ] }} />);
  expect(html.replace(/<[^>]*>/g, '')).toBe('CQ 8A1WWA OI33');
  expect(html).toContain('>WWA</span>');
  expect(html.match(/font-weight:bold/g)).toHaveLength(2);
  expect(html.match(/text-decoration-line:underline/g)).toHaveLength(1);
});

it.each(['light', 'dark'] as const)('keeps the %s preset readable on slot tints and highlights', theme => {
  for (const tint of Object.values(DEFAULT_DISPLAY_SETTINGS.frameTableCycleBackgrounds[theme])) {
    const base = slotPaint(theme, tint);
    const highlight = resolvePaint({ backgroundColor: '#9555ef20' }, theme, base).bg;
    for (const bg of [base, highlight]) {
      expect(resolvePaint({ color: 'rainbow' }, theme, bg).ink?.backgroundImage).toContain('linear-gradient');
    }
  }
});

it('uses the composited new-call highlight for contrast on dark odd slots', () => {
  const slot = slotPaint('dark', DEFAULT_DISPLAY_SETTINGS.frameTableCycleBackgrounds.dark.odd);
  const highlighted = slotPaint('dark', 'rgba(251, 191, 36, 0.2)', slot);
  const result = resolvePaint({ color: 'rainbow' }, 'dark', highlighted);
  expect(result.ink).toBeUndefined();
  expect(readable({ colors: [String(result.box.color)], angle: 90 }, highlighted)).toBe(true);
});
