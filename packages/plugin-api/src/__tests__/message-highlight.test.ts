import { describe, expect, it } from 'vitest';
import { FT8MessageType, matchesMessageHighlight, type MessageHighlightMatch } from '../index.js';

describe('passive semantic message matcher', () => {
  it('matches semantic CQ and exact full sender constraints without firing automation', () => {
    const cq: MessageHighlightMatch = { messageTypes: [FT8MessageType.CQ] };
    expect(matchesMessageHighlight(cq, { messageType: FT8MessageType.CQ })).toBe(true);
    expect(matchesMessageHighlight(cq, { messageType: FT8MessageType.CALL })).toBe(false);
    const sender: MessageHighlightMatch = { ...cq, senderCallsigns: ['JA1AAA/QRP'] };
    expect(matchesMessageHighlight(sender, { messageType: FT8MessageType.CQ, senderCallsign: 'ja1aaa/qrp' })).toBe(true);
    expect(matchesMessageHighlight(sender, { messageType: FT8MessageType.CQ, senderCallsign: 'JA1AAA' })).toBe(false);
    expect(matchesMessageHighlight(sender, { messageType: FT8MessageType.CALL, senderCallsign: 'JA1AAA/QRP' })).toBe(false);
    expect(matchesMessageHighlight({}, { messageType: FT8MessageType.CQ })).toBe(false);
  });
});
