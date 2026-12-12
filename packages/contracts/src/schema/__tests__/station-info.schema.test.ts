import { describe, expect, it } from 'vitest';
import { StationInfoSchema, toPublicStationInfo } from '../station-info.schema.js';

describe('toPublicStationInfo', () => {
  const precise = StationInfoSchema.parse({
    callsign: 'BG7XXX',
    qth: {
      grid: 'OM89EV87',
      location: 'Haidian, Beijing',
      latitude: 39.9042,
      longitude: 116.4074,
      source: 'device',
      accuracy: 35,
    },
  });

  it('hides the coordinates and cuts the grid by default', () => {
    expect(toPublicStationInfo(precise).qth).toEqual({ grid: 'OM89EV', location: 'Haidian, Beijing' });
  });

  it('derives a grid when only coordinates were entered', () => {
    const info = { qth: { latitude: 39.9042, longitude: 116.4074 } };
    expect(toPublicStationInfo(info).qth).toEqual({ grid: 'OM89EV' });
  });

  it('shows everything once the administrator makes the position public', () => {
    const info = { ...precise, qth: { ...precise.qth, publicPrecise: true } };
    expect(toPublicStationInfo(info)).toEqual(info);
  });

  it('leaves a profile without a position alone', () => {
    expect(toPublicStationInfo({ callsign: 'BG7XXX' })).toEqual({ callsign: 'BG7XXX' });
  });
});
