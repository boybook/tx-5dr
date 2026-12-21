/**
 * Shrinks of at most this many pixels are ignored. Sub-pixel rounding at
 * fractional display scaling can make a page report heights that alternate
 * by a pixel or two; following them would make the iframe and its centered
 * modal jitter.
 */
export const PLUGIN_IFRAME_SHRINK_TOLERANCE_PX = 2;

/**
 * Next height of an auto-sized plugin iframe after the page reports `reported`.
 * Growth is always applied so content is never clipped.
 */
export function nextPluginIframeHeight(current: number, reported: number, minHeight: number): number {
  const next = Math.max(Math.ceil(reported), minHeight);
  if (next < current && current - next <= PLUGIN_IFRAME_SHRINK_TOLERANCE_PX) {
    return current;
  }
  return next;
}
