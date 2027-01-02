import { expect, it } from 'vitest';
import { FT8MessageParser } from '@tx5dr/core';
import { projectDecodeAnnotations } from '../decode-presentation.js';

function decode(rawMessage: string, messageId = 'a') {
  return { rawMessage, messageId, message: FT8MessageParser.parseMessage(rawMessage),
    timestamp: 1, slotId: 's', snr: -4, df: 987, dt: 0 };
}

it('resolves only on-air fields and isolates exact ranges from other messages of the same sender', () => {
  const cq = decode('CQ  WWA BA7CK OL62');
  const reply = decode('JA1ABC BA7CK R-12', 'b');
  const result = projectDecodeAnnotations([cq, reply], [
    { callsign: 'BA7CK', decorations: (['sender','grid','target','report','cq','modifier'] as const)
      .map(target => ({ target, style: { underline: true } })) },
    { messageId: 'b', decorations: [{ target: { start: 7, end: 9 }, style: { color: 'rainbow' } }] },
  ]);
  const pieces = (r: typeof cq) => result.get(r.messageId)?.decodeStyle?.spans?.map(
    ({ range }) => r.rawMessage.slice(range.start, range.end));
  expect(pieces(cq)).toEqual(['BA7CK', 'OL62', 'CQ', 'WWA']);
  expect(pieces(reply)).toEqual(['BA7CK', 'JA1ABC', 'R-12', 'BA']);
});

it('merges by property with stable ties, independent of tag capacity', () => {
  const callsign = 'BA7CK';
  const result = projectDecodeAnnotations([decode('CQ BA7CK OL62')], [
    { callsign, pluginName: 'z', priority: 1, label: 'A', row: { underline: true, color: 'danger' } },
    { callsign, pluginName: 'a', priority: 1, tags: [{ text: 'A' }, { text: 'B' }], row: { color: 'success' } },
    { callsign, label: 'C', worked: false, decorations: [{ target: 'grid', style: { color: 'rainbow' } }] },
    { messageId: 'stale', priority: 99, worked: true },
  ]).get('a')!;
  expect(result.decodeAnnotations?.map(b => b.label)).toEqual(['A', 'B']);
  expect(result.decodeStyle).toMatchObject({
    worked: false, row: { color: 'success', underline: true }, spans: [{ range: { start: 9, end: 13 } }],
  });
});

it('discards out-of-bounds offsets and caps segmentation', () => {
  const msg = decode('CQ BA7CK OL62');
  const result = projectDecodeAnnotations([msg], [{ messageId: 'a', label: 'OK',
    decorations: [{ target: { start: 0, end: 200 }, style: { color: 'danger' } }] }]).get('a')!;
  expect(result.decodeStyle).toBeUndefined();
  expect(result.decodeAnnotations?.[0].label).toBe('OK');
  const long = { ...msg, rawMessage: 'X'.repeat(100) };
  const rules = Array.from({ length: 50 }, (_, i) => ({ messageId: 'a',
    decorations: [{ target: { start: 2*i, end: 2*i+1 }, style: { underline: true } }] }));
  const spans = projectDecodeAnnotations([long], rules).get('a')!.decodeStyle!.spans!;
  expect(spans.length).toBe(16);
});
