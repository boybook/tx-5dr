import { describe, expect, it, vi } from 'vitest';
import type { FrameMessage, SlotPack } from '@tx5dr/contracts';

import { LiveDecodeFeed, LIVE_RECENT_SLOTS, buildHeardStations, locateLiveStation } from '../LiveDecodeFeed.js';

function frame(message: string, overrides: Partial<FrameMessage> = {}): FrameMessage {
  return { message, snr: -12, dt: 0.1, freq: 1500, confidence: 1, ...overrides } as FrameMessage;
}

function slotPack(frames: FrameMessage[], startMs = 1_700_000_000_000): SlotPack {
  return {
    slotId: `slot-${startMs}`,
    startMs,
    endMs: startMs + 15_000,
    frames,
    stats: { totalDecodes: 1, successfulDecodes: 1, totalFramesBeforeDedup: frames.length, totalFramesAfterDedup: frames.length, lastUpdated: startMs },
    decodeHistory: [],
    frequencyContext: { frequency: 14_074_000, band: '20m', mode: 'FT8' },
  } as SlotPack;
}

describe('locateLiveStation', () => {
  it('uses the locator when there is one', () => {
    expect(locateLiveStation('JA1ABC', 'PM95')).toMatchObject({ precision: 'grid' });
  });

  it('falls back to the DXCC entity centre with east-positive longitude', () => {
    // CTY lists Japan at 138.38 W-positive, i.e. -138.38; the map needs +138.38.
    const japan = locateLiveStation('JA1ABC');
    expect(japan?.precision).toBe('entity');
    expect(japan?.lng).toBeGreaterThan(120);
    expect(locateLiveStation('W1AW')?.lng).toBeLessThan(-60);
  });
});

describe('buildHeardStations', () => {
  it('places only the known partial sender and preserves the unknown protocol type', () => {
    const stations = buildHeardStations(slotPack([
      frame('<...> JE3GUG PM74'), frame('JA7RL/04 <...> RR73'), frame('<...> BG5DRB 73'),
    ]), new Set(['BG5DRB']));
    expect(stations.map(station => station.decode)).toMatchObject([{
      callsign: 'JE3GUG', messageType: 'unknown', targetCallsign: undefined, location: { precision: 'entity' },
    }]);
  });

  it('keeps heard stations once per slot and leaves out own and transmitted frames', () => {
    const stations = buildHeardStations(slotPack([
      frame('CQ JA1ABC PM95', { snr: -8 }),
      frame('BG5DRB DL1ABC JO62'),
      frame('CQ BG5DRB PM01'),
      frame('CQ VK2JEH QF56', { snr: -999 }),
      frame('JA1ABC BG5DRB -10'),
      frame('CQ JA1ABC PM95', { snr: -5 }),
    ]), new Set(['BG5DRB']));

    expect(stations.map(station => station.decode.callsign).sort()).toEqual(['DL1ABC', 'JA1ABC']);
    expect(stations.find(station => station.decode.callsign === 'JA1ABC')?.decode)
      .toMatchObject({ messageType: 'cq', snr: -5, location: { precision: 'grid' } });
    expect(stations.find(station => station.decode.callsign === 'DL1ABC')?.decode)
      .toMatchObject({ messageType: 'call', targetCallsign: 'BG5DRB' });
  });

  it('places the addressed station by its callsign, not by the grid the sender sends', () => {
    const [station] = buildHeardStations(slotPack([frame('W1AW JA1ABC PM95')]), new Set(['BG5DRB']));
    expect(station?.decode).toMatchObject({
      callsign: 'JA1ABC',
      targetCallsign: 'W1AW',
      location: { precision: 'grid' },
      targetLocation: { precision: 'entity' },
    });
    expect(station?.decode.targetLocation?.lng).toBeLessThan(-60);
    expect(buildHeardStations(slotPack([frame('CQ JA1ABC PM95')]), new Set())[0]?.decode.targetLocation).toBeUndefined();
  });

  it('places the addressed station by the locator it last sent, looked up once per slot', () => {
    const resolveGrid = vi.fn((callsign: string) => (callsign === 'W1AW' ? 'FN31' : undefined));
    const stations = buildHeardStations(
      slotPack([frame('W1AW JA1ABC PM95'), frame('W1AW JA2XYZ PM85'), frame('K1ABC JA3DEF PM74')]),
      new Set(),
      resolveGrid,
    );
    expect(stations[0]?.decode.targetLocation).toMatchObject({ precision: 'grid' });
    expect(stations[0]?.decode.targetLocation?.lat).toBeCloseTo(41.5, 0);
    // Not sent a locator lately: its entity.
    expect(stations[2]?.decode.targetLocation).toMatchObject({ precision: 'entity' });
    expect(resolveGrid).toHaveBeenCalledTimes(2);
  });
});

describe('LiveDecodeFeed', () => {
  function createFeed(overrides: Partial<ConstructorParameters<typeof LiveDecodeFeed>[0]> = {}) {
    const projectSlotPack = vi.fn(async (pack: SlotPack, operatorId: string) => ({
      ...pack,
      frames: pack.frames.map(f => ({
        ...f,
        logbookAnalysis: { isNewCallsign: operatorId !== 'op-3', isNewDxccEntity: false, callsign: 'JA1ABC' },
      })),
    }) as SlotPack);
    const feed = new LiveDecodeFeed({
      projectSlotPack,
      getOperatorLogBookId: operatorId => (operatorId === 'op-3' ? 'book-b' : 'book-a'),
      getStationCallsigns: () => ['bg5drb'],
      getActiveSlotPacks: () => [],
      ...overrides,
    });
    return { feed, projectSlotPack };
  }

  it('analyses once per logbook and keys the analysis by operator', async () => {
    const { feed, projectSlotPack } = createFeed();
    const update = await feed.buildUpdate(slotPack([frame('CQ JA1ABC PM95'), frame('CQ BG5DRB PM01')]), ['op-1', 'op-2', 'op-3']);

    expect(projectSlotPack).toHaveBeenCalledTimes(2);
    expect(update).toMatchObject({ band: '20m', slotMs: 15_000 });
    expect(update.decodes.map(decode => decode.callsign)).toEqual(['JA1ABC']);
    const [decode] = update.decodes;
    expect(decode).not.toHaveProperty('analysis');
    expect(decode.analysisByOperator?.['op-1']).toMatchObject({ isNewCallsign: true });
    expect(decode.analysisByOperator?.['op-2']).toMatchObject({ isNewCallsign: true });
    expect(decode.analysisByOperator?.['op-3']).toMatchObject({ isNewCallsign: false });
  });

  it('still lists heard stations when no operator is in scope', async () => {
    const { feed, projectSlotPack } = createFeed();
    const update = await feed.buildUpdate(slotPack([frame('CQ JA1ABC PM95')]), []);
    expect(projectSlotPack).not.toHaveBeenCalled();
    expect(update.decodes).toHaveLength(1);
    expect(update.decodes[0].analysisByOperator).toBeUndefined();
  });

  it('offers the latest slots with heard stations, oldest first', () => {
    const packs = [0, 1, 2, 3, 4, 5].map(index => slotPack([frame('CQ JA1ABC PM95')], 1_700_000_000_000 + index * 15_000));
    packs.push(slotPack([frame('CQ BG5DRB PM01', { snr: -999 })], 1_700_000_100_000));
    const { feed } = createFeed({ getActiveSlotPacks: () => [...packs].reverse() });
    const recent = feed.getRecentSlotPacks();
    expect(recent).toHaveLength(LIVE_RECENT_SLOTS);
    expect(recent.map(pack => pack.startMs)).toEqual([...recent.map(pack => pack.startMs)].sort());
    expect(recent.at(-1)?.startMs).toBe(packs[5].startMs);
  });
});
