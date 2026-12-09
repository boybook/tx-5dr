import { describe, expect, it } from 'vitest';
import type { OperatorStatus } from '@tx5dr/contracts';
import { buildInProgressQSOGlobeModel, getOperatorHomes, getRenderedArcAltitude, mergeWorkedGridItems } from '../logbookGlobe';

describe('logbookGlobe arc altitude', () => {
  it('keeps nearby QSOs close to the existing visual profile', () => {
    expect(getRenderedArcAltitude(1_200, false)).toBeCloseTo(0.11, 3);
    expect(getRenderedArcAltitude(1_200, true)).toBeCloseTo(0.178, 3);
  });

  it('raises very long arcs so they stay above the globe surface', () => {
    const longHaulAltitude = getRenderedArcAltitude(18_500, false);
    const highlightedLongHaulAltitude = getRenderedArcAltitude(18_500, true);

    expect(longHaulAltitude).toBeGreaterThan(0.7);
    expect(longHaulAltitude).toBeLessThan(0.8);
    expect(highlightedLongHaulAltitude).toBeGreaterThanOrEqual(longHaulAltitude);
  });
});

describe('live map helpers', () => {
  it('adds up worked grids across logbooks', () => {
    expect(mergeWorkedGridItems([
      [{ grid: 'PM95', count: 2, confirmedCount: 1 }],
      [{ grid: 'PM95', count: 1, confirmedCount: 0 }, { grid: 'JO62', count: 1, confirmedCount: 1 }],
    ])).toEqual([
      { grid: 'PM95', count: 3, confirmedCount: 1 },
      { grid: 'JO62', count: 1, confirmedCount: 1 },
    ]);
  });

  it('colours each in-progress QSO by its operator and starts it at the operator grid', () => {
    const op = (id: string, myGrid: string) => ({
      id, currentSlot: 'TX1', context: { myGrid, targetCall: 'JA1ABC', targetGrid: 'PM95' },
    }) as unknown as OperatorStatus;
    const { arcs } = buildInProgressQSOGlobeModel(
      [op('a', 'OM89'), op('b', 'PM01')],
      null,
      { lat: 40, lng: 116 },
      { operatorColors: new Map([['a', '1, 2, 3']]), fromOperatorGrid: true },
    );
    expect(arcs.map(arc => [arc.operatorId, arc.color])).toEqual([
      ['a', 'rgba(1, 2, 3, 0.5)'], // listening: no slot clock, no PTT
      ['b', expect.not.stringContaining('1, 2, 3')],
    ]);
    expect(arcs[1].startLat).not.toBe(arcs[0].startLat);
  });

  it('marks operators transmitting from elsewhere than the station point', () => {
    const op = (id: string, myGrid?: string) => ({ id, context: { myGrid } }) as unknown as OperatorStatus;
    const homes = getOperatorHomes([op('a', 'OM89'), op('b', 'PM01'), op('c', 'PM01'), op('d')], { lat: 39.5, lng: 117 });
    expect(homes.map(home => home.operatorId)).toEqual(['b']);
  });
});
