/**
 * The live map's choices kept between visits: the operator lens, the
 * operator last used to call and the auto view. Unavailable storage (private mode) keeps them
 * for the page only.
 */

const LENS_KEY = 'tx5dr.liveMap.lens';
const LAST_CALLER_KEY = 'tx5dr.liveMap.lastCaller';
const AUTO_VIEW_KEY = 'tx5dr.liveMap.autoView';

function read(key: string): string | undefined {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Kept for this page only.
  }
}

export const liveMapPreferences = {
  getLens: () => read(LENS_KEY),
  setLens: (value: string) => write(LENS_KEY, value),
  getLastCaller: () => read(LAST_CALLER_KEY),
  setLastCaller: (operatorId: string) => write(LAST_CALLER_KEY, operatorId),
  getAutoView: (viewer = false) => viewer ? read(`${AUTO_VIEW_KEY}.viewer`) !== 'off' : read(AUTO_VIEW_KEY) === 'on',
  setAutoView: (enabled: boolean, viewer = false) => write(viewer ? `${AUTO_VIEW_KEY}.viewer` : AUTO_VIEW_KEY, enabled ? 'on' : 'off'),
};
