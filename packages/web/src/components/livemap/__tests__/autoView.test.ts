import { describe, expect, it } from 'vitest';
import {
  AUTO_VIEW_HOME_ALTITUDE,
  AUTO_VIEW_MAX_ALTITUDE,
  AUTO_VIEW_MIN_ALTITUDE,
  angleBetween,
  autoViewDurationMs,
  autoViewEase,
  computeAutoView,
  frameAltitude,
  interpolateView,
  isViewSettled,
} from '../autoView';
import { getFlatMapViewLimits } from '../../../utils/globeMapProjection';

const FRAME = { fovDegrees: 50, aspect: 16 / 9 };
const DEG = Math.PI / 180;
const HANGZHOU = { lat: 30.3, lng: 120.2 };
const TOKYO = { lat: 35.7, lng: 139.7 };
const MOSCOW = { lat: 55.8, lng: 37.6 };
const BUENOS_AIRES = { lat: -34.6, lng: -58.4 };

const heard = (point: { lat: number; lng: number }, ageSlots = 0) => ({ ...point, ageSlots });

describe('computeAutoView', () => {
  it('rests on the station when nothing is on air', () => {
    expect(computeAutoView({ home: HANGZHOU, stations: [], qsoArcs: [] }, FRAME))
      .toEqual({ ...HANGZHOU, altitude: AUTO_VIEW_HOME_ALTITUDE, focus: 'home' });
    expect(computeAutoView({ home: null, stations: [], qsoArcs: [] }, FRAME)).toBeNull();
  });

  it('frames a QSO between its two ends', () => {
    const view = computeAutoView({ home: HANGZHOU, stations: [heard(BUENOS_AIRES)], qsoArcs: [{ start: HANGZHOU, end: MOSCOW }] }, FRAME)!;
    expect(view.focus).toBe('qso');
    // Half-way along the arc: as far from either end.
    expect(Math.abs(angleBetween(view, HANGZHOU) - angleBetween(view, MOSCOW))).toBeLessThan(0.01);
    // The heard station on the far side does not pull the QSO view.
    expect(angleBetween(view, BUENOS_AIRES)).toBeGreaterThan(90 * DEG);
  });

  it('looks along the arc of a QSO with the far side of the world', () => {
    const antipode = { lat: -HANGZHOU.lat, lng: HANGZHOU.lng - 180 };
    const view = computeAutoView({ home: HANGZHOU, stations: [], qsoArcs: [{ start: HANGZHOU, end: antipode }] }, FRAME)!;
    expect(Number.isFinite(view.lat) && Number.isFinite(view.lng)).toBe(true);
    expect(view.altitude).toBe(AUTO_VIEW_MAX_ALTITUDE);
  });

  it('frames the bulk of the stations heard, not a lone far one, and keeps the station in view', () => {
    const japan = Array.from({ length: 12 }, (_, i) => heard({ lat: TOKYO.lat + (i % 3), lng: TOKYO.lng - (i % 4) }));
    const withOutlier = computeAutoView({ home: HANGZHOU, stations: [...japan, heard(BUENOS_AIRES)], qsoArcs: [] }, FRAME)!;
    const withoutOutlier = computeAutoView({ home: HANGZHOU, stations: japan, qsoArcs: [] }, FRAME)!;
    expect(withOutlier.focus).toBe('reception');
    expect(angleBetween(withOutlier, withoutOutlier)).toBeLessThan(5 * DEG);
    expect(withOutlier.altitude).toBeCloseTo(withoutOutlier.altitude, 1);
    // Between the station and Japan, closer to where the stations are.
    expect(angleBetween(withOutlier, TOKYO)).toBeLessThan(angleBetween(withOutlier, HANGZHOU));
  });

  it('leaves out stations on the far side of the world', () => {
    const americas = [heard({ lat: 40.7, lng: -74 }), heard({ lat: -22.9, lng: -43.2 }), heard({ lat: 41.9, lng: -87.6 })];
    const japan = [heard(TOKYO), heard({ lat: 34.7, lng: 135.5 })];
    const view = computeAutoView({ home: HANGZHOU, stations: [...japan, ...americas, heard(BUENOS_AIRES)], qsoArcs: [] }, FRAME)!;
    const japanOnly = computeAutoView({ home: HANGZHOU, stations: japan, qsoArcs: [] }, FRAME)!;
    expect(angleBetween(view, japanOnly)).toBeLessThan(1 * DEG);
    expect(view.altitude).toBeCloseTo(japanOnly.altitude, 5);
    // With only far stations heard, the view rests on the station.
    expect(computeAutoView({ home: HANGZHOU, stations: [heard(BUENOS_AIRES)], qsoArcs: [] }, FRAME)!.focus).toBe('home');
  });

  it('zooms out for stations heard far apart', () => {
    const near = computeAutoView({ home: HANGZHOU, stations: [heard(TOKYO)], qsoArcs: [] }, FRAME)!;
    const far = computeAutoView({ home: HANGZHOU, stations: [heard(TOKYO), heard(MOSCOW), heard({ lat: -33.9, lng: 151.2 })], qsoArcs: [] }, FRAME)!;
    expect(far.altitude).toBeGreaterThan(near.altitude);
  });
});

describe('computeAutoView on the flat map', () => {
  const FLAT_MAX_ALTITUDE = getFlatMapViewLimits(0, FRAME.fovDegrees, FRAME.aspect).maxAltitude;
  const inView = (view: { lat: number; lng: number; altitude: number }, point: { lat: number; lng: number }) => {
    const halfHeight = view.altitude * Math.tan((FRAME.fovDegrees / 2) * DEG) / DEG;
    const dLng = ((((point.lng - view.lng) % 360) + 540) % 360) - 180;
    return Math.abs(point.lat - view.lat) <= halfHeight && Math.abs(dLng) <= halfHeight * FRAME.aspect;
  };

  it('frames the whole arc of a QSO, which bends towards the pole on the map', () => {
    const view = computeAutoView({ home: HANGZHOU, stations: [], qsoArcs: [{ start: HANGZHOU, end: MOSCOW }] }, FRAME, 'flat')!;
    expect(view.focus).toBe('qso');
    expect(inView(view, HANGZHOU) && inView(view, MOSCOW)).toBe(true);
    // The arc's highest point is north of both ends.
    const top = { lat: 62, lng: 80 };
    expect(inView(view, top)).toBe(true);
  });

  it('centres a QSO across the antimeridian on the short side', () => {
    const honolulu = { lat: 21.3, lng: -157.9 };
    const view = computeAutoView({ home: HANGZHOU, stations: [], qsoArcs: [{ start: HANGZHOU, end: honolulu }] }, FRAME, 'flat')!;
    expect(Math.abs(view.lng)).toBeGreaterThan(150);
    expect(inView(view, HANGZHOU) && inView(view, honolulu)).toBe(true);
  });

  it('frames the stations heard and keeps the station in view, within the map', () => {
    const japan = Array.from({ length: 8 }, (_, i) => heard({ lat: TOKYO.lat + (i % 3), lng: TOKYO.lng - (i % 4) }));
    const view = computeAutoView({ home: HANGZHOU, stations: [...japan, heard(BUENOS_AIRES)], qsoArcs: [] }, FRAME, 'flat')!;
    expect(view.focus).toBe('reception');
    expect(inView(view, HANGZHOU) && inView(view, TOKYO)).toBe(true);
    expect(view.altitude).toBeLessThanOrEqual(FLAT_MAX_ALTITUDE);
  });

  it('never zooms out past the map or looks past its edges', () => {
    const view = computeAutoView({ home: HANGZHOU, stations: [], qsoArcs: [{ start: HANGZHOU, end: BUENOS_AIRES }] }, FRAME, 'flat')!;
    expect(view.altitude).toBeLessThanOrEqual(FLAT_MAX_ALTITUDE);
    expect(Math.abs(view.lat)).toBeLessThanOrEqual(getFlatMapViewLimits(view.altitude, FRAME.fovDegrees, FRAME.aspect).maxCenterLatitude);
  });

  it('moves straight across the map', () => {
    const from = { lat: 30, lng: 120, altitude: 1 };
    const to = { lat: 50, lng: 160, altitude: 1 };
    const middle = interpolateView(from, to, 0.5, 'flat');
    expect(middle.lat).toBeCloseTo(40);
    expect(middle.lng).toBeCloseTo(140);
  });
});

describe('frameAltitude', () => {
  it('rises with the radius to frame, within the limits', () => {
    const radii = [0, 5, 20, 40, 60, 90, 150].map(deg => frameAltitude(deg * DEG, FRAME));
    for (let i = 1; i < radii.length; i++) expect(radii[i]!).toBeGreaterThanOrEqual(radii[i - 1]!);
    expect(radii[0]).toBe(AUTO_VIEW_MIN_ALTITUDE);
    expect(radii[radii.length - 1]).toBe(AUTO_VIEW_MAX_ALTITUDE);
  });

  it('frames wider on a portrait screen', () => {
    expect(frameAltitude(30 * DEG, { fovDegrees: 50, aspect: 0.5 }))
      .toBeGreaterThan(frameAltitude(30 * DEG, FRAME));
  });
});

describe('autoViewEase', () => {
  it('starts and ends at rest and spends its second half settling', () => {
    expect(autoViewEase(0)).toBe(0);
    expect(autoViewEase(1)).toBe(1);
    for (let t = 0.05; t < 1; t += 0.05) expect(autoViewEase(t)).toBeGreaterThanOrEqual(autoViewEase(t - 0.05));
    // Slow start, then most of the way covered by mid-time.
    expect(autoViewEase(0.1)).toBeLessThan(0.1);
    expect(autoViewEase(0.5)).toBeGreaterThan(0.8);
    expect(1 - autoViewEase(0.9)).toBeGreaterThan(0.001);
  });
});

describe('moves', () => {
  const from = { ...HANGZHOU, altitude: 1 };
  const to = { ...BUENOS_AIRES, altitude: 2 };

  it('interpolates from the start to the end, rising mid-way on a long move', () => {
    expect(isViewSettled(interpolateView(from, to, 0), from)).toBe(true);
    expect(isViewSettled(interpolateView(from, to, 1), to)).toBe(true);
    const middle = interpolateView(from, to, 0.5);
    expect(middle.altitude).toBeGreaterThan(Math.sqrt(from.altitude * to.altitude) + 0.3);
  });

  it('takes longer the farther it goes', () => {
    const short = autoViewDurationMs(from, { ...TOKYO, altitude: 1 });
    const long = autoViewDurationMs(from, to);
    expect(long).toBeGreaterThan(short);
    expect(short).toBeGreaterThanOrEqual(2800);
    expect(long).toBeLessThanOrEqual(7000);
  });

  it('treats a small difference as already there', () => {
    expect(isViewSettled(from, { lat: HANGZHOU.lat + 1, lng: HANGZHOU.lng + 1, altitude: 1.05 })).toBe(true);
    expect(isViewSettled(from, { ...TOKYO, altitude: 1 })).toBe(false);
    expect(isViewSettled(from, { ...HANGZHOU, altitude: 1.5 })).toBe(false);
  });
});
