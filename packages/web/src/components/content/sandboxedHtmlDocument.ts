/**
 * The page an HTML station description runs in.
 *
 * The description is a whole page written by the station's administrator, scripts
 * included, and every visitor sees it. It runs in an iframe sandboxed without
 * `allow-same-origin`, so it has an opaque origin: it cannot read the visitor's login
 * token, call the TX-5DR API as them, or reach into the page around it. The policy
 * below also keeps it to https resources and stops it from submitting forms.
 *
 * Ahead of the description go the policy, a base style that matches the app's theme
 * (the description's own CSS comes later and wins), and a script that reports the
 * page's height so the frame can grow to fit.
 */

/** Message the frame posts with its content height. */
export const CONTENT_HEIGHT_MESSAGE = 'tx5dr:content-height';

/** Sandbox flags: scripts and new windows, nothing that shares the app's origin. */
export const CONTENT_FRAME_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';

/**
 * The frame's content policy. `allowFrames: false` blocks embedded pages: the desktop
 * app's remote-station windows send every frame's navigation to another site to the
 * system browser (the webview cannot tell a frame from the page), so an embed there
 * would open the browser each time the description is shown.
 */
export function contentSecurityPolicy({ allowFrames = true }: { allowFrames?: boolean } = {}): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline' https:",
    "style-src 'unsafe-inline' https:",
    'img-src https: data: blob:',
    'font-src https: data:',
    'media-src https: data: blob:',
    'connect-src https:',
    allowFrames ? 'frame-src https:' : "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

export interface ContentFrameTheme {
  scheme: 'light' | 'dark';
  fontFamily: string;
  foreground: string;
  muted: string;
  accent: string;
  surface: string;
  border: string;
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
/** Keep a value from closing the style element it is written into. */
const cssValue = (value: string) => value.replace(/[<>{};]/g, '');

const HEIGHT_SCRIPT = `(function () {
  var last = -1;
  function send() {
    var height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height === last) return;
    last = height;
    parent.postMessage({ type: '${CONTENT_HEIGHT_MESSAGE}', height: height }, '*');
  }
  new ResizeObserver(send).observe(document.documentElement);
  addEventListener('load', send);
})();`;

export function buildContentFrameDocument(
  source: string,
  theme: ContentFrameTheme,
  options: { allowFrames?: boolean } = {},
): string {
  const style = `:root {
  color-scheme: ${theme.scheme};
  --tx5dr-font: ${cssValue(theme.fontFamily)};
  --tx5dr-foreground: ${cssValue(theme.foreground)};
  --tx5dr-muted: ${cssValue(theme.muted)};
  --tx5dr-accent: ${cssValue(theme.accent)};
  --tx5dr-surface: ${cssValue(theme.surface)};
  --tx5dr-border: ${cssValue(theme.border)};
}
html, body { margin: 0; background: transparent; }
body { font: 14px/1.6 var(--tx5dr-font); color: var(--tx5dr-foreground); overflow-wrap: anywhere; }
a { color: var(--tx5dr-accent); }
img, video, iframe { max-width: 100%; }
img, video { height: auto; }`;

  // A description that is a whole document still works after this: the browser merges
  // its <html>, skips its second <head> and carries on inside the head opened here.
  return '<!doctype html><html><head><meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(contentSecurityPolicy(options))}">`
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<base target="_blank">'
    + `<style>${style}</style>`
    + `<script>${HEIGHT_SCRIPT}</script>`
    + source;
}
