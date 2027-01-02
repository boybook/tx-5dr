import { describe, expect, it } from 'vitest';
import { DecodeAnnotationSchema } from '../decode-annotation.schema.js';
import { FrameMessageSchema } from '../slot-info.schema.js';

describe('DecodeAnnotationSchema', () => {
  it('accepts a bounded display annotation', () => {
    expect(DecodeAnnotationSchema.parse({
      callsign: 'BA7CK',
      pluginName: 'wwa-helper',
      label: 'WWA',
      tone: 'secondary',
      worked: false,
    })).toMatchObject({ pluginName: 'wwa-helper', label: 'WWA' });
  });

  it('rejects labels longer than the UI budget', () => {
    expect(() => DecodeAnnotationSchema.parse({ callsign: 'K1ABC', label: 'x'.repeat(25) })).toThrow();
  });

  it('accepts annotations on a frame without changing legacy fields', () => {
    const frame = FrameMessageSchema.parse({
      snr: -10,
      freq: 1200,
      dt: 0.1,
      message: 'CQ WWA BA7CK PM95',
      decodeAnnotations: [{ callsign: 'BA7CK', label: 'WWA', tone: 'secondary' }],
    });
    expect(frame.decodeAnnotations).toHaveLength(1);
    expect(frame.message).toContain('CQ WWA');
  });
});

it('limits targets, CSS values, gradients and raw ranges at the boundary', () => {
  const style = { color: 'rainbow' };
  const target = { start: 1, end: 3 };
  for (const annotation of [
    { callsign: 'K1ABC' }, { callsign: 'K1ABC', messageId: '1', label: 'DX' },
    { callsign: 'K1ABC', decorations: [{ target, style }] },
    { messageId: '1', decorations: [{ target: { start: 2, end: 2 }, style }] },
    { messageId: '1', decorations: Array(9).fill({ target, style }) },
    { messageId: '1', tags: [{ text: 'X', style: { display: 'none' } }] },
    ...['url(x)', 'var(--custom)', '#abc', { type: 'linear-gradient', colors: Array(9).fill('#111111') }]
      .map(color => ({ callsign: 'K1ABC', row: { color } })),
  ]) expect(DecodeAnnotationSchema.safeParse(annotation).success).toBe(false);
  expect(DecodeAnnotationSchema.safeParse({
    messageId: '1', decorations: [{ target, style }], worked: false,
    row: { color: { light: '#223344', dark: 'rainbow' } },
  }).success).toBe(true);
});
