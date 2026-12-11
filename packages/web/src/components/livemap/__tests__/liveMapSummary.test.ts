import { describe, expect, it } from 'vitest';
import type { OperatorStatus, SlotPack } from '@tx5dr/contracts';
import { listQsosInProgress, summarizeLatestSlot } from '../liveMapSummary';

type Frame = SlotPack['frames'][number];

function frame(callsign: string, grid?: string, extra: Partial<Frame> = {}, isNewDxccEntity = false): Frame {
  return {
    snr: -10,
    freq: 1000,
    dt: 0.1,
    message: `CQ ${callsign} ${grid ?? ''}`.trim(),
    confidence: 1,
    logbookAnalysis: { callsign, grid, isNewDxccEntity },
    ...extra,
  };
}

function pack(startMs: number, frames: Frame[]): SlotPack {
  return {
    slotId: String(startMs),
    startMs,
    endMs: startMs + 15000,
    frames,
    stats: { totalDecodes: 0, successfulDecodes: 0, totalFramesBeforeDedup: 0, totalFramesAfterDedup: 0, lastUpdated: 0 },
    decodeHistory: [],
  } as SlotPack;
}

describe('summarizeLatestSlot', () => {
  it('counts the latest slot with decodes and finds the farthest station', () => {
    const summary = summarizeLatestSlot([
      pack(1000, [frame('OLD1', 'JN58')]),
      pack(16000, [
        frame('JA1ABC', 'PM95'),
        frame('VK2XYZ', 'QF56', {}, true),
        frame('JA1ABC', 'PM95'),
        frame('BG1AAA'),
      ]),
      // The slot under way has heard nothing yet.
      pack(31000, []),
    ], 'OM89');
    expect(summary?.startMs).toBe(16000);
    expect(summary?.stations).toBe(3);
    expect(summary?.newDxcc).toBe(1);
    expect(summary?.farthest?.callsign).toBe('VK2XYZ');
    expect(summary?.farthest?.km).toBeGreaterThan(8000);
  });

  it('leaves out transmissions and has no farthest without our grid', () => {
    const summary = summarizeLatestSlot([
      pack(1000, [
        frame('BG5ME', 'OM89', { snr: -999 }),
        frame('BG5OP', 'OM89', { operatorId: 'op-1' }),
        frame('JA1ABC', 'PM95'),
      ]),
    ], null);
    expect(summary?.stations).toBe(1);
    expect(summary?.farthest).toBeNull();
  });

  it('counts a decode with no readable sender as a station', () => {
    const garbled: Frame = { snr: -24, freq: 1257, dt: 0.2, message: '<...> HLMG9 7BY D RR73', confidence: 1 };
    expect(summarizeLatestSlot([pack(1000, [garbled, frame('JA1ABC', 'PM95')])], 'OM89')?.stations).toBe(2);
  });

  it('is null before anything is heard', () => {
    expect(summarizeLatestSlot([pack(1000, [frame('BG5ME', 'OM89', { snr: -999 })])], 'OM89')).toBeNull();
  });
});

describe('listQsosInProgress', () => {
  const operator = (id: string, targetCall: string, extra: Partial<OperatorStatus> = {}): OperatorStatus => ({
    id,
    isActive: true,
    isTransmitting: true,
    context: { myCall: 'BG5ME', myGrid: 'OM89', targetCall },
    strategy: { name: 'standard', state: 'TX1', availableSlots: [] },
    ...extra,
  }) as OperatorStatus;

  it('lists active operators with a target, with step and transmit state', () => {
    expect(listQsosInProgress([
      operator('a', 'JA1ABC', { currentSlot: 'TX3', isInActivePTT: true }),
      operator('b', ''),
      operator('c', 'VK2XYZ', { isActive: false }),
    ])).toEqual([
      { operatorId: 'a', myCall: 'BG5ME', targetCall: 'JA1ABC', step: 'TX3', transmitting: true },
    ]);
  });
});
