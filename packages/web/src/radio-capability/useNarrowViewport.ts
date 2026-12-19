import { useCallback, useSyncExternalStore } from 'react';

/** Same breakpoint as the radio control panel's mobile layout. */
export const NARROW_VIEWPORT_QUERY = '(max-width: 767px)';
/** Touch-first input, whatever the width (phones and tablets). */
export const COARSE_POINTER_QUERY = '(pointer: coarse)';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.(query).matches);
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
    const list = window.matchMedia(query);
    list.addEventListener?.('change', onChange);
    return () => list.removeEventListener?.('change', onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => matches(query), () => false);
}

export function useNarrowViewport(): boolean {
  return useMediaQuery(NARROW_VIEWPORT_QUERY);
}

export function useCoarsePointer(): boolean {
  return useMediaQuery(COARSE_POINTER_QUERY);
}
