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

const FRAME = { fovDegrees: 50, aspect: 16 / 9 };
const DEG = Math.PI / 180;
const HANGZHOU = { lat: 30.3, lng: 120.2 };
const TOKYO = { lat: 35.7, lng: 139.7 };
const MOSCOW = { lat: 55.8, lng: 37.6 };
const BUENOS_AIRES = { lat: -34.6, lng: -58.4 };

const heard = (point: { lat: number; lng: number }, ageSlots = 0) => ({ ...point, ageSlots });

describe('computeAutoView', () => {
  it('rests on the station when nothing is on air', () => {
    expect(computeAutoView({ home: HANGZHOU, stations: [], qsoPoints: [] }, FRAME))
      .toEqual({ ...HANGZHOU, altitude: AUTO_VIEW_HOME_ALTITUDE, focus: 'home' });
    expect(computeAutoView({ home: null, stations: [], qsoPoints: [] }, FRAME)).toBeNull();
  });

  it('frames a QSO between its two ends', () => {
    const view = computeAutoView({ home: HANGZHOU, stations: [heard(BUENOS_AIRES)], qsoPoints: [HANGZHOU, MOSCOW] }, FRAME)!;
    expect(view.focus).toBe('qso');
    // Half-way along the arc: as far from either end.
    expect(Math.abs(angleBetween(view, HANGZHOU) - angleBetween(view, MOSCOW))).toBeLessThan(0.01);
    // The heard station on the far side does not pull the QSO view.
    expect(angleBetween(view, BUENOS_AIRES)).toBeGreaterThan(90 * DEG);
  });

  it('looks along the arc of a QSO with the far side of the world', () => {
    const antipode = { lat: -HANGZHOU.lat, lng: HANGZHOU.lng - 180 };
    const view = computeAutoView({ home: HANGZHOU, stations: [], qsoPoints: [HANGZHOU, antipode] }, FRAME)!;
    expect(Number.isFinite(view.lat) && Number.isFinite(view.lng)).toBe(true);
    expect(view.altitude).toBe(AUTO_VIEW_MAX_ALTITUDE);
  });

  it('frames the bulk of the stations heard, not a lone far one, and keeps the station in view', () => {
    const japan = Array.from({ length: 12 }, (_, i) => heard({ lat: TOKYO.lat + (i % 3), lng: TOKYO.lng - (i % 4) }));
    const withOutlier = computeAutoView({ home: HANGZHOU, stations: [...japan, heard(BUENOS_AIRES)], qsoPoints: [] }, FRAME)!;
    const withoutOutlier = computeAutoView({ home: HANGZHOU, stations: japan, qsoPoints: [] }, FRAME)!;
    expect(withOutlier.focus).toBe('reception');
    expect(angleBetween(withOutlier, withoutOutlier)).toBeLessThan(5 * DEG);
    expect(withOutlier.altitude).toBeCloseTo(withoutOutlier.altitude, 1);
    // Between the station and Japan, closer to where the stations are.
    expect(angleBetween(withOutlier, TOKYO)).toBeLessThan(angleBetween(withOutlier, HANGZHOU));
  });

  it('zooms out for stations heard far apart', () => {
    const near = computeAutoView({ home: HANGZHOU, stations: [heard(TOKYO)], qsoPoints: [] }, FRAME)!;
    const far = computeAutoView({ home: HANGZHOU, stations: [heard(TOKYO), heard(MOSCOW), heard({ lat: -33.9, lng: 151.2 })], qsoPoints: [] }, FRAME)!;
    expect(far.altitude).toBeGreaterThan(near.altitude);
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
