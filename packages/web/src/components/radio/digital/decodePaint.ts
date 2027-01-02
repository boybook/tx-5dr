import type { CSSProperties } from 'react';
import type { DecodeColor, DecodeInlineStyle, DecodePaint, DecodeBadge } from '@tx5dr/contracts';

export type Theme = 'light' | 'dark';
const palette = {
  light: { foreground: '#11181c', neutral: '#404049', muted: '#586174', primary: '#1554b0', secondary: '#6d28d9',
    success: '#076449', warning: '#904000', danger: '#b31938' },
  dark: { foreground: '#ecedee', neutral: '#dadbe3', muted: '#b1b6c5', primary: '#93c5fd', secondary: '#c4b5fd',
    success: '#74ebbb', warning: '#ffca70', danger: '#ff99aa' },
};
const rainbow = {
  // Preserve the seven original light-theme hues at full HSL saturation.
  light: ['#de003c', '#c14500', '#926500', '#008027', '#0075aa', '#344fff', '#b900e0'],
  lightTinted: ['#cd0037', '#b34000', '#885e00', '#007624', '#006c9d', '#1332ff', '#ab00cf'],
  dark: ['#ff809c', '#ff9326', '#ebc200', '#00d56e', '#1dc0ff', '#9e9eff', '#ef80ff'],
};
export type Paint = { colors: string[]; angle: number };
const solid = (color: string): Paint => ({ colors: [color], angle: 90 });
export const surface = (theme: Theme) => solid(theme === 'dark' ? '#18181b' : '#ffffff');

function paint(value: DecodeColor, theme: Theme): Paint {
  const v: DecodePaint = typeof value === 'object' && 'light' in value ? value[theme] : value;
  if (typeof v !== 'string') return { colors: v.colors, angle: v.angle ?? 90 };
  if (v === 'rainbow') return { colors: rainbow[theme], angle: 90 };
  return solid(v.startsWith('#') ? v : palette[theme][v as keyof typeof palette.light]);
}

function fill(p: Paint) {
  return p.colors.length === 1 ? p.colors[0] : `linear-gradient(${p.angle}deg, ${p.colors.join(', ')})`;
}

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
function mix(a: string, b: string, amount: number) {
  const end = rgb(b);
  return '#' + rgb(a).map((start, i) => Math.round(start + (end[i] - start) * amount)
    .toString(16).padStart(2, '0')).join('');
}

/** Composite the configured slot tint before evaluating inline text contrast. */
export function slotPaint(theme: Theme, tint: string, base = surface(theme)) {
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([.\d]+))?\s*\)$/.exec(tint);
  if (!rgba) return /^#[a-f0-9]{6}$/i.test(tint) ? solid(tint) : base;
  const color = '#' + rgba.slice(1, 4).map(v => Number(v).toString(16).padStart(2, '0')).join('');
  return solid(mix(base.colors[0], color, Number(rgba[4] ?? 1)));
}

function luminance(hex: string) {
  const [r, g, b] = rgb(hex).map(v => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Check the full sampled luminance interval, including transitions between stops.
function bounds(p: Paint) {
  const samples = p.colors.map(luminance);
  for (let i = 1; i < p.colors.length; i++) {
    for (const t of [0.25, 0.5, 0.75]) samples.push(luminance(mix(p.colors[i-1], p.colors[i], t)));
  }
  return [Math.min(...samples) + 0.05, Math.max(...samples) + 0.05];
}

export function readable(fg: Paint, bg: Paint) {
  const [a, b] = bounds(fg);
  const [c, d] = bounds(bg);
  return a / d >= 4.5 || c / b >= 4.5;
}

export function resolvePaint(style: DecodeInlineStyle, theme: Theme, base = surface(theme)) {
  let bg = base;
  if (style.backgroundColor) {
    const raw = paint(style.backgroundColor, theme);
    bg = { ...raw, colors: raw.colors.map(c => c.length === 9
      ? mix(base.colors[0], c, parseInt(c.slice(7), 16) / 255) : c) };
  }
  let fg = paint(style.color ?? 'foreground', theme);
  // On tinted rows preserve the gradient before falling back to monochrome.
  if (fg.colors === rainbow.light && !readable(fg, bg)) fg = { ...fg, colors: rainbow.lightTinted };
  if (fg.colors.some(c => c.length !== 7) || !readable(fg, bg)) {
    const contrast = [solid('#ffffff'), solid('#000000')].find(c => readable(c, bg));
    if (contrast) fg = contrast;
    else {
      fg = paint('foreground', theme);
      bg = surface(theme);
    }
  }
  const box: CSSProperties = {
    background: fill(bg),
    fontStyle: style.fontStyle,
    fontWeight: style.fontWeight === 'medium' ? 500 : style.fontWeight,
    textDecorationLine: style.underline ? 'underline' : undefined,
    color: fg.colors[0],
  };
  if (style.radius) box.borderRadius = { none: 0, small: 3, full: 999 }[style.radius];
  if (style.borderColor) {
    const border = paint(style.borderColor, theme);
    box.border = '1px solid transparent';
    box.background = `${layer(bg)} padding-box, ${layer(border)} border-box`;
  }
  return { box, bg, ink: fg.colors.length > 1 ? { backgroundImage: fill(fg), backgroundClip: 'text',
    WebkitBackgroundClip: 'text', color: 'transparent' } : undefined };
}

function layer(p: Paint) {
  return p.colors.length > 1 ? fill(p) : `linear-gradient(${fill(p)}, ${fill(p)})`;
}

export function tagPaint(tag: DecodeBadge, theme: Theme) {
  const tone = tag.tone ?? 'neutral';
  const variant = tag.variant ?? 'soft';
  const backgroundColor = variant === 'solid' ? tone : variant === 'outline' ? undefined
    : mix(surface(theme).colors[0], palette[theme][tone], 0.12) as `#${string}`;
  return resolvePaint({
    color: variant === 'solid' ? 'foreground' : tone, backgroundColor,
    borderColor: variant === 'outline' ? tone : undefined, ...tag.style,
  }, theme);
}

export function accentPaint(color: DecodeColor, theme: Theme) {
  return fill(paint(color, theme));
}
