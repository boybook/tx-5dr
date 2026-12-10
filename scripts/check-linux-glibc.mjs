#!/usr/bin/env node
// Checks that every ELF file in a packaged Linux app runs on the oldest glibc
// and libstdc++ TX-5DR supports.
//
// A binary records the symbol versions it needs from glibc and libstdc++. The
// dynamic loader refuses to start it ("version `GLIBC_2.39' not found") when
// the system lacks one, unless the linker marked that version WEAK: then the
// symbols behind it are optional and the binary falls back without them.
// Binaries pick these versions up from whatever system they are linked on, so
// a newer CI runner silently raises what users need.
//
// Usage: node scripts/check-linux-glibc.mjs <directory> [max-glibc] [max-glibcxx]

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Debian 12 / Bookworm: glibc 2.36, GCC 12.
export const DEFAULT_MAX_GLIBC = '2.36';
export const DEFAULT_MAX_GLIBCXX = '3.4.30';

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

export function isElfHeader(buf) {
  return buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
}

/**
 * Versions a binary requires, from `readelf -V` output: the entries of its
 * version-needs section, without those the linker marked WEAK. Version
 * definitions (what a library itself provides) are not requirements.
 */
export function parseRequiredVersions(readelfVersionInfo) {
  const required = [];
  for (const line of readelfVersionInfo.split('\n')) {
    const m = line.match(/^\s*0x[0-9a-f]+:\s+Name:\s+(\S+)\s+Flags:\s+(.+?)\s+Version:/i);
    if (!m) continue;
    if (/\bWEAK\b/i.test(m[2])) continue;
    required.push(m[1]);
  }
  return required;
}

/** Highest required GLIBC_ and GLIBCXX_ versions, or null where none. */
export function highestRequired(versionNames) {
  const highest = { glibc: null, glibcxx: null };
  for (const name of versionNames) {
    const m = name.match(/^(GLIBC|GLIBCXX)_(\d+(?:\.\d+)*)$/);
    if (!m) continue;
    const key = m[1] === 'GLIBC' ? 'glibc' : 'glibcxx';
    if (!highest[key] || compareVersions(m[2], highest[key]) > 0) highest[key] = m[2];
  }
  return highest;
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

function readHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4);
    const n = fs.readSync(fd, buf, 0, 4, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

export function checkElfTree(root, { maxGlibc = DEFAULT_MAX_GLIBC, maxGlibcxx = DEFAULT_MAX_GLIBCXX } = {}) {
  const results = [];
  const failures = [];
  for (const file of walk(root)) {
    if (!isElfHeader(readHeader(file))) continue;
    const info = execFileSync('readelf', ['-V', '--wide', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const { glibc, glibcxx } = highestRequired(parseRequiredVersions(info));
    const rel = path.relative(root, file);
    results.push({ file: rel, glibc, glibcxx });
    if (glibc && compareVersions(glibc, maxGlibc) > 0) {
      failures.push(`${rel}: needs GLIBC_${glibc}, newer than ${maxGlibc}`);
    }
    if (glibcxx && compareVersions(glibcxx, maxGlibcxx) > 0) {
      failures.push(`${rel}: needs GLIBCXX_${glibcxx}, newer than ${maxGlibcxx}`);
    }
  }
  return { results, failures };
}

function main(argv) {
  const [root, maxGlibc = DEFAULT_MAX_GLIBC, maxGlibcxx = DEFAULT_MAX_GLIBCXX] = argv;
  if (!root) {
    console.error('Usage: node scripts/check-linux-glibc.mjs <directory> [max-glibc] [max-glibcxx]');
    return 2;
  }
  const { results, failures } = checkElfTree(root, { maxGlibc, maxGlibcxx });
  if (results.length === 0) {
    console.error(`No ELF files found under ${root}`);
    return 1;
  }
  const byVersion = [...results].sort((a, b) => compareVersions(b.glibc ?? '0', a.glibc ?? '0'));
  for (const r of byVersion.slice(0, 10)) {
    console.log(`glibc ${r.glibc ?? '-'}  libstdc++ ${r.glibcxx ?? '-'}  ${r.file}`);
  }
  if (failures.length > 0) {
    console.error(`\n${failures.length} problem(s) against glibc ${maxGlibc} / GLIBCXX_${maxGlibcxx}:`);
    for (const f of failures) console.error(`  - ${f}`);
    return 1;
  }
  console.log(`\nAll ${results.length} ELF files run on glibc ${maxGlibc} with libstdc++ GLIBCXX_${maxGlibcxx}.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
