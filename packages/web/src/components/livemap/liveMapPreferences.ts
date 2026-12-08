/**
 * The live map's choices kept between visits: the operator lens and the
 * operator last used to call. Unavailable storage (private mode) keeps them
 * for the page only.
 */

const LENS_KEY = 'tx5dr.liveMap.lens';
const LAST_CALLER_KEY = 'tx5dr.liveMap.lastCaller';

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
};
