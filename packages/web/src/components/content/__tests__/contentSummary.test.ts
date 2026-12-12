// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { summarizeContent } from '../contentSummary';

describe('summarizeContent', () => {
  it('reads Markdown as text', () => {
    const source = '# BG5ABC\n\n**IC-7300**, 100 W into a [dipole](https://example.com).\n\n- 40 m\n- 20 m\n\n![antenna](a.png)';
    expect(summarizeContent(source, 'markdown')).toBe('BG5ABC IC-7300, 100 W into a dipole. 40 m 20 m');
  });

  it('reads table cells as words', () => {
    expect(summarizeContent('| Rig | Power |\n| --- | --- |\n| FT-991A | 50 W |', undefined)).toBe('Rig Power FT-991A 50 W');
  });

  it('reads HTML text without scripts or styles, spacing blocks apart', () => {
    const source = '<!doctype html><html><head><title>x</title><style>p{color:red}</style></head>'
      + '<body><h1>BG5ABC</h1><p>Remote <b>station</b></p><script>alert(1)</script></body></html>';
    expect(summarizeContent(source, 'html')).toBe('BG5ABC Remote station');
  });

  it('cuts long text at a word', () => {
    const summary = summarizeContent('word '.repeat(100), 'markdown', 22);
    expect(summary).toBe('word word word word…');
  });
});
