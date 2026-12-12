// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clampShare,
  DEFAULT_STATION_PAGE_LAYOUT,
  readStationPageLayout,
  writeStationPageLayout,
} from '../stationPageLayout';

describe('station page layout', () => {
  beforeEach(() => localStorage.clear());

  it('starts from the default and remembers changes', () => {
    expect(readStationPageLayout()).toEqual(DEFAULT_STATION_PAGE_LAYOUT);
    writeStationPageLayout({ wideTextShare: 0.3, narrowGlobeShare: 0.6, showInfo: true, showGlobe: false });
    expect(readStationPageLayout()).toEqual({ wideTextShare: 0.3, narrowGlobeShare: 0.6, showInfo: true, showGlobe: false });
  });

  it('never hides both panes, and ignores broken values', () => {
    localStorage.setItem('tx5dr-station-page-layout', JSON.stringify({ showInfo: false, showGlobe: false, wideTextShare: 'x' }));
    expect(readStationPageLayout()).toMatchObject({ showInfo: false, showGlobe: true, wideTextShare: 0.4 });
    localStorage.setItem('tx5dr-station-page-layout', '{not json');
    expect(readStationPageLayout()).toEqual(DEFAULT_STATION_PAGE_LAYOUT);
  });

  it('keeps both panes at their minimum size', () => {
    expect(clampShare(0.05, 1000, 280, 240)).toBeCloseTo(0.28);
    expect(clampShare(0.95, 1000, 280, 240)).toBeCloseTo(0.76);
    expect(clampShare(0.5, 1000, 280, 240)).toBe(0.5);
    expect(clampShare(0.9, 400, 280, 240)).toBeCloseTo(280 / 520);
  });
});
