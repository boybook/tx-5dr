// The About page lists key dependencies with a version. The list is written by
// hand, so check each npm entry against the version the workspace declares.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import dependencies from '../dependencies.json';

const repoRoot = join(import.meta.dirname, '../../../../..');
const packagesDir = join(repoRoot, 'packages');

function declaredVersions(): Map<string, Set<string>> {
  const manifests = [
    join(repoRoot, 'package.json'),
    ...readdirSync(packagesDir).map(name => join(packagesDir, name, 'package.json')),
  ].filter(existsSync);
  const versions = new Map<string, Set<string>>();
  for (const file of manifests) {
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, string> | undefined>;
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
        // "^1.2.3", "1.2.3", "patch:pkg@npm%3A1.2.3#..." → "1.2.3"
        const version = /(\d+\.\d+\.\d+)/.exec(decodeURIComponent(spec))?.[1];
        if (!version) continue;
        if (!versions.has(name)) versions.set(name, new Set());
        versions.get(name)!.add(version);
      }
    }
  }
  return versions;
}

/** "19.x" matches 19.3.1; "0.2.x" matches 0.2.4; "2.2.1" matches only itself. */
function matches(listed: string, declared: string): boolean {
  const parts = listed.split('.');
  return parts.every((part, i) => part === 'x' || part === declared.split('.')[i]);
}

it('lists the versions the workspace declares', () => {
  const declared = declaredVersions();
  const stale: string[] = [];
  for (const dep of dependencies) {
    const versions = declared.get(dep.name);
    if (!versions) continue; // Not an npm dependency (Tauri, WSJT-X).
    if (![...versions].some(version => matches(dep.version, version))) {
      stale.push(`${dep.name}: listed ${dep.version}, declared ${[...versions].join(', ')}`);
    }
  }
  expect(stale).toEqual([]);
});
