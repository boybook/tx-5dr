import { describe, expect, it } from 'vitest';
import { FT8MessageParser } from '@tx5dr/core';
import type { SlotInfo } from '@tx5dr/contracts';
import type { ScoredCandidate } from '@tx5dr/plugin-api';
import { chooseAutoCall, projectCandidates } from '../AutoCallCandidates.js';

const rawMessage = 'CQ JA1AAA PM95';
const slot: SlotInfo = { id: 'tx', startMs: 30000, mode: 'FT8', utcSeconds: 30, phaseMs: 0, driftMs: 0, cycleNumber: 0 };
const candidate: ScoredCandidate = {
  rawMessage, message: FT8MessageParser.parseMessage(rawMessage), timestamp: 15000,
  slotId: 'rx', df: 1200, dt: 0.2, snr: -13, score: 5,
};
const lastMessage = { slotInfo: slot, message: { message: rawMessage, freq: 1200, dt: 0.2, snr: 10 } };

describe('Host-owned auto-call sources', () => {
  it('cannot inject, rewrite, duplicate or rescore a dropped reception', () => {
    const altered = { ...candidate, snr: 42, score: 12, message: FT8MessageParser.parseMessage('CQ JA2BBB PM95') };
    const projected = projectCandidates([candidate], [altered, altered, { ...altered, df: 1500 }], (m, returned) => ({ ...m, score: returned.score }));
    expect(projected).toEqual([{ ...candidate, score: 12 }]);
    expect(projectCandidates([], [altered], m => m)).toEqual([]);
  });

  it('binds to an eligible current sender and exact coordinates, never a cached frame', () => {
    const proposal = { callsign: 'JA1AAA', lastMessage };
    const choose = (p = proposal, rows = [candidate]) => chooseAutoCall(rows, [{ pluginName: 'watch', proposal: p }], slot, false);
    expect(choose()?.source).toBe(candidate);
    expect(choose(proposal, [])).toBeUndefined();
    expect(choose(proposal, [{ ...candidate, reliability: { status: 'unverified' } }])).toBeUndefined();
    expect(choose({ ...proposal, callsign: 'JA2BBB' })).toBeUndefined();
    expect(choose({ ...proposal, lastMessage: { ...lastMessage, slotInfo: { ...slot, id: 'old' } } })).toBeUndefined();
    expect(choose({ ...proposal, lastMessage: { ...lastMessage, message: { ...lastMessage.message, freq: 1350 } } })).toBeUndefined();
  });
});
