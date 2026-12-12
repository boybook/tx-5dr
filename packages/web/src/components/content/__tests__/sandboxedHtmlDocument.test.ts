// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildContentFrameDocument, CONTENT_FRAME_SANDBOX } from '../sandboxedHtmlDocument';

const theme = {
  scheme: 'dark' as const,
  fontFamily: 'system-ui',
  foreground: 'white',
  muted: 'gray',
  accent: 'oklch(0.6 0.2 250)',
  surface: 'black',
  border: 'gray',
};

describe('buildContentFrameDocument', () => {
  it('never shares the app origin', () => {
    expect(CONTENT_FRAME_SANDBOX).not.toContain('allow-same-origin');
    expect(CONTENT_FRAME_SANDBOX).not.toContain('allow-top-navigation');
  });

  it('puts the policy ahead of the description, which may be a whole document', () => {
    const page = buildContentFrameDocument('<!doctype html><html><head><script>x()</script></head><body>hi</body></html>', theme);
    const document = new DOMParser().parseFromString(page, 'text/html');
    const first = document.head.firstElementChild?.nextElementSibling;
    expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('x()'));
    expect(document.body.textContent).toBe('hi');
  });

  it('can block embedded pages, for windows that would open them in the browser', () => {
    expect(buildContentFrameDocument('', theme)).toContain('frame-src https:');
    expect(buildContentFrameDocument('', theme, { allowFrames: false })).toContain("frame-src 'none'");
  });

  it('keeps theme values inside the style', () => {
    const page = buildContentFrameDocument('', { ...theme, fontFamily: 'a</style><script>bad()</script>' });
    expect(page).not.toContain('</style><script>bad');
  });
});
