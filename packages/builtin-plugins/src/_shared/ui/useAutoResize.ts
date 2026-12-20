/// <reference types="@tx5dr/plugin-api/bridge" />
import { useEffect } from 'react';

/**
 * Measure the page content height to report to the host.
 *
 * `scrollHeight` is an integer that can round a fractional layout height
 * (common under 125% / 150% display scaling) down, leaving the content a
 * fraction of a pixel taller than the iframe. Take the rounded-up layout
 * height as well so the iframe always fits its content.
 */
export function measureContentHeight(body: Pick<HTMLElement, 'scrollHeight' | 'getBoundingClientRect'>): number {
  return Math.max(Math.ceil(body.getBoundingClientRect().height), body.scrollHeight);
}

/**
 * Automatically reports iframe content height to the host via Bridge SDK.
 *
 * Uses a `ResizeObserver` on `document.body` and calls `tx5dr.resize()`
 * whenever the content height changes. Call once at the top level of every
 * plugin page component.
 */
export function useAutoResize() {
  useEffect(() => {
    const bridge = window.tx5dr;
    let lastHeight = 0;
    const report = () => {
      const h = measureContentHeight(document.body);
      if (h <= 0 || h === lastHeight) return;
      lastHeight = h;
      bridge.resize(h);
    };
    const observer = new ResizeObserver(report);
    observer.observe(document.body);
    report();
    return () => observer.disconnect();
  }, []);
}
