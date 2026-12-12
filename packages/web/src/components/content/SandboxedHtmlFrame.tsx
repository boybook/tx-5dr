import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildContentFrameDocument,
  CONTENT_FRAME_SANDBOX,
  CONTENT_HEIGHT_MESSAGE,
  type ContentFrameTheme,
} from './sandboxedHtmlDocument';
import { getDesktopStationKind } from '../../utils/desktopBridge';

/** Even a description whose script keeps growing it stops here. */
const HEIGHT_LIMIT = 20000;

function readTheme(element: Element): ContentFrameTheme {
  const root = getComputedStyle(document.documentElement);
  const variable = (name: string, fallback: string) => root.getPropertyValue(name).trim() || fallback;
  return {
    scheme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    fontFamily: getComputedStyle(element).fontFamily || 'system-ui, sans-serif',
    foreground: variable('--foreground', 'CanvasText'),
    muted: variable('--muted', 'GrayText'),
    accent: variable('--accent', 'LinkText'),
    surface: variable('--surface', 'Canvas'),
    border: variable('--separator', 'GrayText'),
  };
}

/** The app's theme as the frame needs it, re-read when the theme class changes. */
function useFrameTheme(ref: React.RefObject<HTMLElement | null>): ContentFrameTheme | null {
  const [theme, setTheme] = useState<ContentFrameTheme | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setTheme((previous) => {
      const next = readTheme(element);
      return previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
    });
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => observer.disconnect();
  }, [ref]);
  return theme;
}

interface SandboxedHtmlFrameProps {
  html: string;
  /** Taller content scrolls inside the frame. Without it the frame grows to fit. */
  maxHeight?: number;
  title: string;
  className?: string;
}

/**
 * Shows an HTML page written by the station's administrator in a sandboxed frame with
 * no origin (see sandboxedHtmlDocument.ts), as tall as its content.
 */
export const SandboxedHtmlFrame: React.FC<SandboxedHtmlFrameProps> = ({ html, maxHeight, title, className = '' }) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const theme = useFrameTheme(wrapperRef);
  const [contentHeight, setContentHeight] = useState(0);
  const srcDoc = useMemo(
    () => (theme ? buildContentFrameDocument(html, theme, { allowFrames: getDesktopStationKind() !== 'remote' }) : undefined),
    [html, theme],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // Only this frame's page; its scripts could send anything, so the value is bounded.
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { type?: unknown; height?: unknown } | null;
      if (data?.type !== CONTENT_HEIGHT_MESSAGE || typeof data.height !== 'number' || !Number.isFinite(data.height)) return;
      setContentHeight(Math.max(0, Math.min(HEIGHT_LIMIT, Math.ceil(data.height))));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const height = maxHeight != null ? Math.min(contentHeight, maxHeight) : contentHeight;

  return (
    <div ref={wrapperRef} className={className}>
      {srcDoc != null && (
        <iframe
          ref={frameRef}
          title={title}
          srcDoc={srcDoc}
          sandbox={CONTENT_FRAME_SANDBOX}
          referrerPolicy="no-referrer"
          className="block w-full border-0"
          // Matching the page's scheme keeps the browser from painting an opaque backdrop.
          style={{ height, colorScheme: theme?.scheme }}
        />
      )}
    </div>
  );
};
