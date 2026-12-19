import { useEffect, useState } from 'react';
import { isElectron, isMacOS } from '../utils/config';

/**
 * Horizontal space, in window points, that the macOS traffic lights occupy. The
 * desktop app moves them to 16pt from the left, centred in the 48pt toolbar row
 * (`with_toolbar_traffic_lights` in the Tauri shell), so the buttons end at 78pt
 * on macOS 26/27; the rest is a small visual gap.
 */
export const MAC_TRAFFIC_LIGHT_RESERVED_PT = 88;

/** Height, in window points, of the toolbar row that holds the traffic lights. */
export const MAC_TITLEBAR_ROW_PT = 48;

/** Page zoom factor the desktop shell reports; 1 in browsers. */
export function readZoomFactor(): number {
  const zoomFactor = window.electronAPI?.window?.getZoomFactor?.();
  return typeof zoomFactor === 'number' && Number.isFinite(zoomFactor) && zoomFactor > 0
    ? zoomFactor
    : 1;
}

/**
 * Converts a distance in window points to CSS pixels at the given page zoom.
 * Page zoom scales CSS pixels but not the native window controls.
 */
export function windowPointsToCssPixels(points: number, zoomFactor: number): number {
  return Math.ceil(points / zoomFactor);
}

function readInset(points: number): number | null {
  if (!isElectron() || !isMacOS()) {
    return null;
  }
  return windowPointsToCssPixels(points, readZoomFactor());
}

function useMacTitlebarInset(points: number): number | null {
  const [inset, setInset] = useState<number | null>(() => readInset(points));

  useEffect(() => {
    if (!isElectron() || !isMacOS()) {
      return;
    }
    const update = () => setInset(readInset(points));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [points]);

  return inset;
}

/**
 * Left inset, in CSS pixels, that keeps content at the window's left edge clear of
 * the macOS traffic lights. Returns null outside the macOS desktop app.
 * Page zoom changes the CSS viewport, so the window `resize` event covers it.
 */
export function useMacTitlebarLeftInset(): number | null {
  return useMacTitlebarInset(MAC_TRAFFIC_LIGHT_RESERVED_PT);
}

/**
 * Top inset, in CSS pixels, that keeps content at the window's top-left corner
 * (such as a window-sized dialog) below the traffic lights. Null outside the macOS
 * desktop app.
 */
export function useMacTitlebarTopInset(): number | null {
  return useMacTitlebarInset(MAC_TITLEBAR_ROW_PT);
}
