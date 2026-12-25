import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * `--page-inset-*` (see index.css) in CSS pixels: what the system covers at an edge
 * of a page that fills the screen, 0 elsewhere. For canvases and layout decisions,
 * which need a number; everything else uses the variable. Measured inside
 * `container` when given, whose ancestors may override the variable, otherwise in
 * the body.
 */
export function usePageInset(edge: 'top' | 'left' | 'right', container?: RefObject<HTMLElement | null>): number {
  const [inset, setInset] = useState(0);

  useLayoutEffect(() => {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = `position:absolute;top:0;left:0;width:1px;height:var(--page-inset-${edge});visibility:hidden;pointer-events:none`;
    (container?.current ?? document.body).appendChild(probe);
    const measure = () => setInset(Math.round(probe.getBoundingClientRect().height));
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(probe);
    return () => {
      observer?.disconnect();
      probe.remove();
    };
  }, [edge, container]);

  return inset;
}
