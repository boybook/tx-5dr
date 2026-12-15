import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

/**
 * Which globe layers are shown, remembered per globe (the live map window and
 * the logbook page each keep their own choice). Stored as one JSON object per
 * variant; unknown or unreadable values fall back to the default.
 */
export type GlobeLayer =
  | 'workedGrids'
  | 'qsoHistory'
  | 'terminator'
  | 'live'
  | 'reception'
  | 'messages'
  /** History arcs from the whole logbook (one per grid) instead of the current page. */
  | 'wholeLog'
  /** Live map: signals between other stations, flown once as they are heard. */
  | 'liveSignals';

const storageKey = (variant: string) => `tx5dr.globe.layers.${variant}`;

function readLayers(variant: string): Partial<Record<GlobeLayer, boolean>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(variant)) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Partial<Record<GlobeLayer, boolean>>
      : {};
  } catch {
    return {};
  }
}

export function loadGlobeLayer(variant: string, layer: GlobeLayer, fallback: boolean): boolean {
  const value = readLayers(variant)[layer];
  return typeof value === 'boolean' ? value : fallback;
}

export function saveGlobeLayer(variant: string, layer: GlobeLayer, value: boolean): void {
  try {
    localStorage.setItem(storageKey(variant), JSON.stringify({ ...readLayers(variant), [layer]: value }));
  } catch {
    // Unavailable storage (private mode): kept for this page only.
  }
}

/** A layer toggle that starts from the last choice on this globe and remembers changes. */
export function usePersistedGlobeLayer(
  variant: string,
  layer: GlobeLayer,
  fallback: boolean,
): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [value, setValue] = useState(() => loadGlobeLayer(variant, layer, fallback));
  const setAndSave = useCallback<Dispatch<SetStateAction<boolean>>>((next) => {
    setValue((current) => {
      const resolved = typeof next === 'function' ? next(current) : next;
      if (resolved !== current) saveGlobeLayer(variant, layer, resolved);
      return resolved;
    });
  }, [variant, layer]);
  return [value, setAndSave];
}
