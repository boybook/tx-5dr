// HeroUI v3 renders a Switch's input inside Switch.Content (React Aria's
// SwitchButton). A Switch.Control outside it draws a track that cannot be
// clicked, and a Switch without Switch.Content has no input at all. The
// anatomy in the HeroUI 3.2.9 docs shows the control outside, so check every
// Switch in the source.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const srcRoot = join(import.meta.dirname, '..');

function* tsxFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* tsxFiles(path);
    else if (name.endsWith('.tsx') && !name.includes('.test.')) yield path;
  }
}

it('puts every Switch.Control inside Switch.Content', () => {
  const problems: string[] = [];
  for (const file of tsxFiles(srcRoot)) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/<Switch(?=[\s>])/g)) {
      const end = source.indexOf('</Switch>', match.index);
      if (end === -1) continue;
      const block = source.slice(match.index, end);
      const content = block.indexOf('<Switch.Content');
      const contentEnd = block.indexOf('</Switch.Content>');
      const control = block.indexOf('<Switch.Control');
      if (control === -1) continue;
      if (content === -1 || control < content || control > contentEnd) {
        const line = source.slice(0, match.index).split('\n').length;
        problems.push(`${relative(srcRoot, file)}:${line}`);
      }
    }
  }
  expect(problems).toEqual([]);
});
