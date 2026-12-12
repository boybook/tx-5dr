import { describe, expect, it } from 'vitest';
import { DEFAULT_AUTO_RANGE, normalizeAutoRange, SpectrumAutoRange } from './SpectrumAutoRange';

const row = (db: number) => new Float32Array(120).fill(db);

describe('audio waterfall range', () => {
  it('drops obsolete settings and constrains persisted values', () => {
    expect(normalizeAutoRange({ minPercentile: 15, maxPercentile: 100, updateInterval: 1, rangeExpansionFactor: 8 }))
      .toEqual({ brightnessDb: 0, dynamicRangeDb: 48 });
    expect(normalizeAutoRange({ brightnessDb: 1, dynamicRangeDb: 42 })).toEqual({ brightnessDb: 1, dynamicRangeDb: 42 });
    expect(normalizeAutoRange({ brightnessDb: -9, dynamicRangeDb: 999 })).toEqual({ brightnessDb: -6, dynamicRangeDb: 60 });
    expect(normalizeAutoRange({ brightnessDb: '6', dynamicRangeDb: NaN })).toEqual(DEFAULT_AUTO_RANGE);
  });

  it('tracks the floor, not isolated peaks, and remaps the controls without new frames', () => {
    const tracker = new SpectrumAutoRange(3000);
    const spectrum = row(-90);
    for (let i = 0; i < spectrum.length; i += 4) spectrum[i] = -20;
    expect(tracker.minimum(spectrum, DEFAULT_AUTO_RANGE)).toBe(-93.5);
    expect(tracker.minimum(spectrum, { brightnessDb: 3, dynamicRangeDb: 30 })).toBe(-96.5);
    expect(tracker.minimum(spectrum, { brightnessDb: -6, dynamicRangeDb: 60 })).toBe(-87.5);
  });

  it('keeps the chosen width within manual limits at silence and overload', () => {
    const tracker = new SpectrumAutoRange(3000);
    expect(tracker.minimum(row(-200), DEFAULT_AUTO_RANGE)).toBe(-120);
    expect(tracker.minimum(row(10), DEFAULT_AUTO_RANGE)).toBe(-8);
  });

  it('limits the influence of dark filter skirts and ignores invalid values', () => {
    const tracker = new SpectrumAutoRange(3000);
    expect(tracker.minimum(row(NaN), DEFAULT_AUTO_RANGE)).toBeNull();
    const filtered = row(-90).fill(-108, 0, 16).fill(-108, 102);
    expect(tracker.minimum(filtered, DEFAULT_AUTO_RANGE)).toBeGreaterThanOrEqual(-95.5);
    expect(tracker.minimum(row(Infinity), DEFAULT_AUTO_RANGE)).toBeNull();
    expect(tracker.minimum([], DEFAULT_AUTO_RANGE)).toBeNull();
  });

  it.each([513, 4097, 8193])('rejects common gain steps and ramps without delaying a weak trace (%i bins)', length => {
    const tracker = new SpectrumAutoRange(3000);
    const original = Float32Array.from({ length }, (_, i) => -96 + (i % 7) + (i === 100 ? 12 : 0));
    const reference = tracker.minimum(original, DEFAULT_AUTO_RANGE)!;
    for (const gain of [0, 0, 30, 0, 3, 6, 9, 12, 15, 10, 5, 0]) {
      const shifted = original.map(v => v + gain);
      const min = tracker.minimum(shifted, DEFAULT_AUTO_RANGE)!;
      expect(min).toBe(reference + gain);
      expect(shifted[100] - min).toBe(original[100] - reference);
    }
  });

  it('preserves RX, TX and noise-only rows independently through a newest-first rebuild', () => {
    const tracker = new SpectrumAutoRange(3000);
    const history = [row(-90), row(-35), row(-85), row(-65)];
    const map = (r: Float32Array) => tracker.minimum(r, DEFAULT_AUTO_RANGE);
    const appended = history.map(map);
    expect(appended).toEqual([-93.5, -38.5, -88.5, -68.5]);
    expect(history.reverse().map(map)).toEqual(appended.reverse());
    expect(history.map(r => tracker.minimum(r, { brightnessDb: 2, dynamicRangeDb: 42 })))
      .toEqual([-70.5, -90.5, -40.5, -95.5]);
  });
});
