import { useEffect, useState } from 'react';
import { readZoomFactor } from './useMacTitlebarInset';

/**
 * Corner radius, in CSS pixels, used where the shell reports none: browsers,
 * Windows and Linux.
 */
export const DEFAULT_WINDOW_CORNER_RADIUS_PX = 12.5;

/**
 * The window's corner radius in CSS pixels. The macOS desktop app reports the
 * radius AppKit draws the window with (it differs between macOS releases, and is
 * 0 in full screen); page zoom scales CSS pixels but not the window, so the
 * points are divided by the zoom factor.
 */
export function readWindowCornerRadiusPx(): number {
  const points = window.electronAPI?.window?.getCornerRadius?.();
  if (typeof points !== 'number' || !Number.isFinite(points) || points < 0) {
    return DEFAULT_WINDOW_CORNER_RADIUS_PX;
  }
  return points / readZoomFactor();
}

/**
 * Tracks the window's corner radius. The desktop shell fires `resize` when the
 * radius or the page zoom changes.
 */
export function useWindowCornerRadius(): number {
  const [radius, setRadius] = useState(readWindowCornerRadiusPx);

  useEffect(() => {
    const update = () => setRadius(readWindowCornerRadiusPx());
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return radius;
}
