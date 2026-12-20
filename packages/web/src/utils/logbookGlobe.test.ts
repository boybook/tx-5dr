import { describe, expect, it } from 'vitest';
import type { OperatorStatus, QSORecord } from '@tx5dr/contracts';
import { gridToCoordinates } from '@tx5dr/core';
import { buildInProgressQSOGlobeModel, buildPagedQSOGlobeModel, buildWholeLogGlobeModel, keepDatumObjects, buildSignalFlightArc, buildSignalLandingRing, type GlobeArc } from './logbookGlobe';

const keepArcObjects = (previous: ReadonlyMap<string, GlobeArc>, next: GlobeArc[]) => {
  const kept = keepDatumObjects(previous, next, ['color']);
  return { arcs: kept.items, byKey: kept.byKey };
};

const qso = { id: '1', callsign: 'JA1ABC', grid: 'PM95', myGrid: 'PM01', frequency: 14_074_000, mode: 'FT8', startTime: 1_700_000_000_000 } as unknown as QSORecord;
// A precise QTH that is not the centre of the QSOs' own grid square.
const stationInfo = { qth: { latitude: 21.4, longitude: 110.3, grid: 'OL61' } } as never;
const calling = {
  id: 'op-1',
  currentSlot: 'TX2',
  context: { targetCall: 'VK2JEH', targetGrid: 'QF56', myGrid: 'OM89' },
} as unknown as OperatorStatus;

describe('QSOs in progress on the logbook globe', () => {
  // Regression: arcs in progress left from the station info's QTH while the
  // home marker (and every history arc) stood on the QSOs' grid.
  it('leaves from the home point the globe shows', () => {
    const model = buildPagedQSOGlobeModel([qso], stationInfo);
    const home = model.homePoint!;
    const [arc] = buildInProgressQSOGlobeModel([calling], stationInfo, home).arcs;
    expect(arc).toMatchObject({ startLat: home.lat, startLng: home.lng });
    expect(model.arcs[0]).toMatchObject({ startLat: home.lat, startLng: home.lng });
  });

  it('falls back to the station info without a home point', () => {
    const [arc] = buildInProgressQSOGlobeModel([calling], stationInfo).arcs;
    expect(arc).toMatchObject({ startLat: 21.4, startLng: 110.3 });
  });
});

describe('the station point on the globe', () => {
  const imported = { ...qso, myGrid: undefined } as QSORecord;
  const fn31 = gridToCoordinates('FN31')!;

  it('falls back to the operator grid without a record grid or station location', () => {
    const live = buildPagedQSOGlobeModel([], { callsign: 'N0CALL' } as never, 'fn31');
    expect(live.homePoint).toMatchObject({ lat: fn31.lat, lng: fn31.lon, grid: 'FN31', isHome: true });
    const logbook = buildPagedQSOGlobeModel([imported], null, 'FN31');
    expect(logbook.homePoint).toMatchObject({ lat: fn31.lat, lng: fn31.lon });
    expect(logbook.arcs[0]).toMatchObject({ startLat: fn31.lat, startLng: fn31.lon });
  });

  it('prefers the record grid and the station location to the operator grid', () => {
    const pm01 = gridToCoordinates('PM01')!;
    expect(buildPagedQSOGlobeModel([qso], null, 'FN31').homePoint).toMatchObject({ lat: pm01.lat, lng: pm01.lon });
    expect(buildPagedQSOGlobeModel([imported], stationInfo, 'FN31').homePoint).toMatchObject({ lat: 21.4, lng: 110.3 });
    const ol61 = gridToCoordinates('OL61')!;
    const stationGridOnly = { qth: { grid: 'OL61' } } as never;
    expect(buildPagedQSOGlobeModel([imported], stationGridOnly, 'FN31').homePoint).toMatchObject({ lat: ol61.lat, lng: ol61.lon });
  });

  it('has no station point without any position', () => {
    expect(buildPagedQSOGlobeModel([imported], null, '').homePoint).toBeNull();
    expect(buildPagedQSOGlobeModel([imported], null, 'not a grid').homePoint).toBeNull();
  });
});

describe('the message on an arc in progress', () => {
  const SLOT_MS = 15_000;
  // Slot 0 of the epoch is even; slot 1 odd.
  const evenSlot = { slotStartMs: 0, slotMs: SLOT_MS };
  const oddSlot = { slotStartMs: SLOT_MS, slotMs: SLOT_MS };
  const sending = {
    ...calling,
    isTransmitting: true,
    transmitCycles: [0],
    currentTransmissions: [{ streamId: 's', text: 'VK2JEH BG5AAA OM89', audioFrequencyHz: 1500 }],
  } as unknown as OperatorStatus;

  it('is on the air in the operator\'s transmit slots and waits in the others', () => {
    const tx = buildInProgressQSOGlobeModel([sending], stationInfo, null, { slotClock: evenSlot });
    const rx = buildInProgressQSOGlobeModel([sending], stationInfo, null, { slotClock: oddSlot });
    expect(tx.labels[0]).toMatchObject({ text: 'VK2JEH BG5AAA OM89', phase: 'tx' });
    expect(rx.labels[0]).toMatchObject({ text: 'VK2JEH BG5AAA OM89', phase: 'rx' });
    // Same arc either way: only its colour and dash motion change.
    expect(tx.arcs[0].dashAnimateTime).toBeGreaterThan(0);
    expect(rx.arcs[0].dashAnimateTime).toBe(0);
    const { color: _txColor, dashAnimateTime: _txDash, ...txIdentity } = tx.arcs[0];
    const { color: _rxColor, dashAnimateTime: _rxDash, ...rxIdentity } = rx.arcs[0];
    expect(txIdentity).toEqual(rxIdentity);
  });

  it('counts an active PTT as on the air without a slot clock', () => {
    const model = buildInProgressQSOGlobeModel([{ ...sending, isInActivePTT: true }], stationInfo);
    expect(model.labels[0].phase).toBe('tx');
  });

  it('waits while transmitting is switched off', () => {
    const model = buildInProgressQSOGlobeModel([{ ...sending, isTransmitting: false }], stationInfo, null, { slotClock: evenSlot });
    expect(model.labels[0].phase).toBe('rx');
  });

  it('shows the transmission addressed to the arc\'s partner', () => {
    const parallel = {
      ...sending,
      currentTransmissions: [
        { streamId: 'a', text: 'JA1XYZ BG5AAA -10', audioFrequencyHz: 1200 },
        { streamId: 'b', text: 'VK2JEH BG5AAA R-05', audioFrequencyHz: 1500 },
      ],
    } as unknown as OperatorStatus;
    expect(buildInProgressQSOGlobeModel([parallel], stationInfo).labels[0].text).toBe('VK2JEH BG5AAA R-05');
  });

  it('has no label without a message', () => {
    expect(buildInProgressQSOGlobeModel([calling], stationInfo).labels).toEqual([]);
  });

  describe('while calling CQ', () => {
    const cq = (id: string, myGrid: string, extra: Partial<OperatorStatus> = {}) => ({
      id,
      currentSlot: 'TX6',
      isTransmitting: true,
      transmitCycles: [0],
      context: { targetCall: '', myGrid, myCall: id },
      currentTransmissions: [{ streamId: 's', text: `CQ ${id} ${myGrid}`, audioFrequencyHz: 1500 }],
      ...extra,
    }) as unknown as OperatorStatus;
    const home = { lat: 21.4, lng: 110.3 };

    it('sits above the station with no arc', () => {
      const model = buildInProgressQSOGlobeModel([cq('BG5AAA', 'OL61')], stationInfo, home, { slotClock: evenSlot });
      expect(model.arcs).toEqual([]);
      expect(model.labels).toEqual([expect.objectContaining({
        text: 'CQ BG5AAA OL61', phase: 'tx', anchor: 'station',
        startLat: home.lat, startLng: home.lng, endLat: home.lat, endLng: home.lng,
      })]);
    });

    it('gives each operator its own label, at its own grid when elsewhere', () => {
      const model = buildInProgressQSOGlobeModel(
        [cq('BG5AAA', 'OL61'), cq('BG5BBB', 'OL61'), cq('BG5CCC', 'PM01')],
        stationInfo,
        home,
        { slotClock: evenSlot, fromOperatorGrid: true, operatorColors: new Map([['BG5BBB', '1, 2, 3']]) },
      );
      expect(model.labels.map(label => [label.id, label.anchor, label.rgb])).toEqual([
        ['BG5AAA:home', 'operator', '244, 63, 94'],
        ['BG5BBB:home', 'operator', '1, 2, 3'],
        ['BG5CCC:home', 'operator', '244, 63, 94'],
      ]);
      // Two operators on one grid share a point; the layer stacks their labels.
      expect(model.labels[0].endLat).toBe(model.labels[1].endLat);
      expect(model.labels[2].endLat).not.toBe(model.labels[0].endLat);
    });

    it('stays at the station point for an operator within a kilometre of it', () => {
      const grid = gridToCoordinates('OL61jj')!;
      const station = { lat: grid.lat + 0.001, lng: grid.lon };
      const model = buildInProgressQSOGlobeModel([cq('BG5AAA', 'OL61jj')], stationInfo, station, { fromOperatorGrid: true });
      expect(model.labels[0]).toMatchObject({ anchor: 'station', endLat: station.lat, endLng: station.lng });
    });

    it('shows nothing for an operator not set to transmit', () => {
      const model = buildInProgressQSOGlobeModel([cq('BG5AAA', 'OL61', { isTransmitting: false })], stationInfo, home);
      expect(model.labels).toEqual([]);
    });
  });
});

describe('arc objects across model rebuilds', () => {
  // Regression: every logbook reload rebuilt the model with new arc objects,
  // and globe.gl dropped and rebuilt every tube, so all the arcs blinked.
  it('keeps the object of an arc that still describes the same QSO', () => {
    const first = keepArcObjects(new Map(), buildPagedQSOGlobeModel([qso], stationInfo).arcs);
    const rebuilt = buildPagedQSOGlobeModel([{ ...qso }], stationInfo).arcs;
    expect(rebuilt[0]).not.toBe(first.arcs[0]);
    const second = keepArcObjects(first.byKey, rebuilt);
    expect(second.arcs[0]).toBe(first.arcs[0]);
  });

  it('carries a new colour onto the kept object', () => {
    const [arc] = buildPagedQSOGlobeModel([qso], stationInfo).arcs;
    const first = keepArcObjects(new Map(), [arc]);
    const faded = { ...arc, color: 'rgba(59, 130, 246, 0.2)' };
    const second = keepArcObjects(first.byKey, [faded]);
    expect(second.arcs[0]).toBe(arc);
    expect(arc.color).toBe('rgba(59, 130, 246, 0.2)');
  });

  it('gives a changed QSO its own object and keeps equal ones apart', () => {
    const [arc] = buildPagedQSOGlobeModel([qso], stationInfo).arcs;
    const twin = { ...arc };
    const first = keepArcObjects(new Map(), [arc, twin]);
    const changed = { ...arc, mode: 'FT4' };
    const second = keepArcObjects(first.byKey, [{ ...arc }, changed, { ...arc }]);
    expect(second.arcs[0]).toBe(arc);
    expect(second.arcs[1]).toBe(changed);
    expect(second.arcs[2]).toBe(twin);
  });

  // Regression: a new ring object starts an extra pulse at once, so the rings
  // on reception targets, QSO targets and home flashed on every refresh.
  it('keeps ring objects across rebuilds', () => {
    const ring = () => ({ id: 'target:JA1ABC', lat: 35, lng: 139, color: ['a', 'b'], maxRadius: 2.4, propagationSpeed: 1.3, repeatPeriod: 2400 });
    const first = keepDatumObjects(new Map(), [ring()]);
    const second = keepDatumObjects(first.byKey, [ring(), { ...ring(), id: 'ping:JA1ABC:2' }]);
    expect(second.items[0]).toBe(first.items[0]);
    expect(second.items[1]).not.toBe(first.items[0]);
  });

  it("ignores what three-globe hangs on a drawn datum", () => {
    const ring = { lat: 35, lng: 139, color: ['a'], maxRadius: 1.6, propagationSpeed: 2.4, repeatPeriod: 0 };
    const first = keepDatumObjects(new Map(), [ring]);
    const drawn = Object.assign(ring, { __threeObjRing: { toJSON: () => { throw new Error('stringified'); } } });
    const second = keepDatumObjects(first.byKey, [drawn]);
    expect(second.items[0]).toBe(first.items[0]);
  });
});

describe('red arcs', () => {
  // Users found the red arcs of QSOs in progress too heavy next to the history.
  it('stay close to the width of the history arcs', () => {
    const history = buildPagedQSOGlobeModel([qso], stationInfo).arcs[0];
    const [inProgress] = buildInProgressQSOGlobeModel([calling], stationInfo).arcs;
    expect(inProgress.stroke).toBeLessThanOrEqual(history.stroke * 1.6);
  });

  // Regression: each operator update stamped the arc with a new start time and
  // strategy state, so the arc was rebuilt and its dashes restarted.
  it('keep their object while the QSO goes on', () => {
    const first = keepArcObjects(new Map(), buildInProgressQSOGlobeModel([calling], stationInfo).arcs);
    const later = { ...calling, currentSlot: 'TX3', strategy: { name: 'x', state: 'TX3', availableSlots: [] } } as unknown as OperatorStatus;
    const second = keepArcObjects(first.byKey, buildInProgressQSOGlobeModel([later], stationInfo).arcs);
    expect(second.arcs[0]).toBe(first.arcs[0]);
  });
});

describe('the whole logbook on the globe', () => {
  const home = buildPagedQSOGlobeModel([qso], null).homePoint!;
  const items = [
    { grid: 'PM95', count: 120, confirmedCount: 40 },
    { grid: 'GF05', count: 1, confirmedCount: 0 },
    { grid: 'QF56', count: 9, confirmedCount: 2 },
  ];
  const alpha = (arc: GlobeArc) => Number(/([\d.]+)\)$/.exec(arc.color)![1]);

  it('draws one arc per worked grid, all from the station point', () => {
    const model = buildWholeLogGlobeModel(items, home);
    expect(model.arcs.map(arc => arc.grid)).toEqual(['PM95', 'GF05', 'QF56']);
    for (const arc of model.arcs) expect(arc).toMatchObject({ startLat: home.lat, startLng: home.lng });
    expect(model.summary).toMatchObject({ qsoCount: 130, uniqueGridCount: 3, droppedInvalidGrid: 0 });
  });

  it('makes often-worked grids brighter and bigger', () => {
    const model = buildWholeLogGlobeModel(items, home);
    const [busy, single, some] = model.arcs;
    expect(alpha(busy!)).toBeGreaterThan(alpha(some!));
    expect(alpha(some!)).toBeGreaterThan(alpha(single!));
    expect(model.remotePoints[0]!.size).toBeGreaterThan(model.remotePoints[1]!.size);
  });

  it('measures the farthest grid from the station point', () => {
    const model = buildWholeLogGlobeModel(items, home);
    // GF05 (Argentina) is roughly the antipode of PM01
    expect(model.summary.farthestDistanceKm).toBeGreaterThan(18_000);
  });

  it('keeps worked grids as points without a station point', () => {
    const model = buildWholeLogGlobeModel(items, null);
    expect(model.arcs).toHaveLength(0);
    expect(model.remotePoints).toHaveLength(3);
    expect(model.homeRing).toBeNull();
  });
});

describe('buildSignalFlightArc', () => {
  const ja = { callsign: 'JA1ABC', lat: 35.7, lng: 139.7, approximate: false };
  const w6 = { callsign: 'W6XYZ', lat: 34.0, lng: -118.2, approximate: false };
  const alpha = (color: string) => Number(/([\d.]+)\)$/.exec(color)![1]);

  it('flies one streak from the sender to the addressed station', () => {
    const { arc, durationMs } = buildSignalFlightArc({ id: 's0|JA1ABC|W6XYZ', slotStartMs: 0, from: ja, to: w6 });
    expect([arc.startLat, arc.endLat]).toEqual([ja.lat, w6.lat]);
    // One streak: it starts just before the arc, and the gap behind it is longer than the arc.
    expect(arc.dashGap! + arc.dashLength!).toBeGreaterThan(1);
    expect(arc.dashInitialGap).toBeCloseTo(arc.dashGap! + arc.dashLength! - arc.dashLength!);
    expect(arc.dashTailFade).toBe(true);
    expect(durationMs).toBeGreaterThan(arc.dashAnimateTime!);
  });

  it('ripples once, small, where a signal lands', () => {
    const { ring, durationMs } = buildSignalLandingRing({ id: 'a', slotStartMs: 0, from: ja, to: w6 });
    expect([ring.lat, ring.lng]).toEqual([w6.lat, w6.lng]);
    expect(ring.repeatPeriod).toBe(0);
    expect(ring.maxRadius).toBeLessThan(3);
    expect(durationMs).toBeLessThan(1000);
    const flight = buildSignalFlightArc({ id: 'a', slotStartMs: 0, from: ja, to: w6 });
    expect(flight.landsAtMs).toBeLessThan(flight.durationMs);
  });

  it('flies faster at a quicker pace', () => {
    const calm = buildSignalFlightArc({ id: 'a', slotStartMs: 0, from: ja, to: w6 });
    const busy = buildSignalFlightArc({ id: 'a', slotStartMs: 0, from: ja, to: w6 }, 0.6);
    expect(busy.arc.dashAnimateTime).toBeCloseTo(calm.arc.dashAnimateTime! * 0.6, -1);
    expect(busy.durationMs).toBeLessThan(calm.durationMs);
  });

  it('flies longer over longer paths and fainter towards an estimated end', () => {
    const near = buildSignalFlightArc({ id: 'a', slotStartMs: 0, from: ja, to: { ...ja, callsign: 'HL1ABC', lat: 37.5, lng: 127 } });
    const far = buildSignalFlightArc({ id: 'b', slotStartMs: 0, from: ja, to: w6 });
    expect(far.durationMs).toBeGreaterThan(near.durationMs);
    const estimated = buildSignalFlightArc({ id: 'c', slotStartMs: 0, from: ja, to: { ...w6, approximate: true } });
    expect(alpha(estimated.arc.color)).toBeLessThan(alpha(far.arc.color));
  });
});
