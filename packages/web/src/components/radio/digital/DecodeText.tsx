import type { DecodeFrameStyle, DecodeInlineStyle } from '@tx5dr/contracts';
import { resolvePaint, surface, type Paint, type Theme } from './decodePaint';

export function DecodeText({ text, effects, theme, bg = surface(theme) }: {
  text: string; effects: DecodeFrameStyle; theme: Theme; bg?: Paint;
}) {
  const { row, spans = [] } = effects;
  const boundaries = new Set([0, text.length]);
  for (const { range } of spans) {
    if (range.end > text.length) continue;
    boundaries.add(range.start);
    boundaries.add(range.end);
  }
  const cuts = [...boundaries].sort((a, b) => a - b);
  return <>{cuts.slice(1).map((end, i) => {
    const start = cuts[i];
    const style: DecodeInlineStyle = { color: row?.color };
    // The Host sends highest priority first. Override individual properties, never whole styles.
    for (let j = spans.length - 1; j >= 0; j--) {
      const { range, style: overlay } = spans[j];
      if (range.start <= start && range.end >= end && range.end <= text.length) Object.assign(style, overlay);
    }
    const fragment = text.slice(start, end);
    if (!Object.values(style).some(v => v !== undefined)) return fragment;
    const { box, ink, bg: local } = resolvePaint(style, theme, bg);
    if (local === bg && !style.borderColor) delete box.background;
    return <span key={start} style={box}>{ink
      ? <span className="decode-gradient" style={ink}>{fragment}</span> : fragment}</span>;
  })}</>;
}
