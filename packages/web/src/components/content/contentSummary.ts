import type { StationDescriptionFormat } from '@tx5dr/contracts';

const BLOCK_SELECTOR = 'address, article, aside, blockquote, br, dd, div, dl, dt, figcaption, figure, footer, '
  + 'h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, td, th, tr, ul';

function htmlText(source: string): string {
  // DOMParser documents run no scripts and load nothing.
  const document = new DOMParser().parseFromString(source, 'text/html');
  document.querySelectorAll('script, style, noscript, template, head').forEach((element) => element.remove());
  document.body.querySelectorAll(BLOCK_SELECTOR).forEach((element) => element.after(' '));
  return document.body.textContent ?? '';
}

function markdownText(source: string): string {
  return source
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '');
}

/**
 * The description as plain text, for places with room for a line or two: whitespace
 * collapsed, cut at a word near `maxLength` with an ellipsis.
 */
export function summarizeContent(source: string, format: StationDescriptionFormat | undefined, maxLength = 160): string {
  const text = (format === 'html' ? htmlText(source) : markdownText(source)).replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const space = cut.lastIndexOf(' ');
  return `${(space > maxLength * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
