import { useEffect, useState } from 'react';
import { pluginCardElementId } from './PluginIntroCard';

const HIGHLIGHT_MS = 2400;

/**
 * Scrolls to the requested plugin's card once it is rendered and highlights it briefly.
 * Returns the name of the card to highlight.
 */
export function usePluginCardFocus(focusPluginName: string | undefined, isRendered: boolean): string | null {
  const [highlighted, setHighlighted] = useState<string | null>(null);

  useEffect(() => {
    if (!focusPluginName || !isRendered) return;
    setHighlighted(focusPluginName);
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(pluginCardElementId(focusPluginName))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const timer = window.setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [focusPluginName, isRendered]);

  return highlighted;
}
