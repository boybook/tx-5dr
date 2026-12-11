import { describe, expect, it } from 'vitest';
import {
  coordinatesToGrid,
  getGridBounds,
  gridContainsCoordinates,
  gridLengthForAccuracy,
} from '../grid.js';

describe('coordinatesToGrid', () => {
  it('encodes known stations', () => {
    expect(coordinatesToGrid(41.714775, -72.72726, 6)).toBe('FN31PR');
    expect(coordinatesToGrid(39.9042, 116.4074, 4)).toBe('OM89');
    expect(coordinatesToGrid(39.9042, 116.4074, 6)).toBe('OM89EV');
    expect(coordinatesToGrid(39.9042, 116.4074, 8)).toBe('OM89EV87');
  });

  it('keeps the poles and the antimeridian inside the grid', () => {
    expect(coordinatesToGrid(90, 180, 6)).toBe('RR99XX');
    expect(coordinatesToGrid(-90, -180, 6)).toBe('AA00AA');
  });

  it('rejects positions out of range', () => {
    expect(coordinatesToGrid(91, 0)).toBeUndefined();
    expect(coordinatesToGrid(0, Number.NaN)).toBeUndefined();
  });

  it('round-trips through the cell bounds', () => {
    for (const [lat, lon] of [[35.6812, 139.7671], [-33.8688, 151.2093], [51.5074, -0.1278], [-22.9068, -43.1729]]) {
      for (const length of [4, 6, 8] as const) {
        expect(gridContainsCoordinates(coordinatesToGrid(lat, lon, length), lat, lon)).toBe(true);
      }
    }
  });
});

describe('getGridBounds', () => {
  it('narrows an 8-character locator to its extended square', () => {
    const bounds = getGridBounds('OM89EV87');
    expect(bounds).not.toBeNull();
    expect(bounds!.lonMax - bounds!.lonMin).toBeCloseTo(2 / 240, 9);
    expect(bounds!.latMax - bounds!.latMin).toBeCloseTo(1 / 240, 9);
    expect(gridContainsCoordinates('OM89EV87', 39.9042, 116.4074)).toBe(true);
  });
});

describe('gridLengthForAccuracy', () => {
  it('does not claim more than the fix knows', () => {
    expect(gridLengthForAccuracy(30)).toBe(8);
    expect(gridLengthForAccuracy(2000)).toBe(6);
    expect(gridLengthForAccuracy(20000)).toBe(4);
    expect(gridLengthForAccuracy(undefined)).toBe(6);
  });
});
