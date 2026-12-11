/**
 * How the station page is split, remembered on this device: the share the text takes
 * beside the globe in a wide window, the share the globe takes above the text in a
 * narrow one, and which of the two is shown.
 */
export interface StationPageLayout {
  /** Width of the text panel as a share of the page, side by side. */
  wideTextShare: number;
  /** Height of the globe band as a share of the page, stacked. */
  narrowGlobeShare: number;
  showInfo: boolean;
  showGlobe: boolean;
}

export const DEFAULT_STATION_PAGE_LAYOUT: StationPageLayout = {
  wideTextShare: 0.4,
  narrowGlobeShare: 0.4,
  showInfo: true,
  showGlobe: true,
};

const STORAGE_KEY = 'tx5dr-station-page-layout';

const share = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(0.9, Math.max(0.1, value)) : fallback;

export function readStationPageLayout(): StationPageLayout {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<StationPageLayout> | null;
    if (!stored || typeof stored !== 'object') return DEFAULT_STATION_PAGE_LAYOUT;
    const showInfo = stored.showInfo !== false;
    // Never both hidden: the page would be empty.
    const showGlobe = stored.showGlobe !== false || !showInfo;
    return {
      wideTextShare: share(stored.wideTextShare, DEFAULT_STATION_PAGE_LAYOUT.wideTextShare),
      narrowGlobeShare: share(stored.narrowGlobeShare, DEFAULT_STATION_PAGE_LAYOUT.narrowGlobeShare),
      showInfo,
      showGlobe,
    };
  } catch {
    return DEFAULT_STATION_PAGE_LAYOUT;
  }
}

export function writeStationPageLayout(layout: StationPageLayout): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Private mode or a full store: the layout is just not remembered.
  }
}

/**
 * The share the first pane can take of `total` pixels while both panes keep their
 * minimum size; with too little room for both minimums, they split it in proportion.
 */
export function clampShare(value: number, total: number, minFirst: number, minSecond: number): number {
  if (total <= 0) return value;
  if (total < minFirst + minSecond) return minFirst / (minFirst + minSecond);
  return Math.min(1 - minSecond / total, Math.max(minFirst / total, value));
}
