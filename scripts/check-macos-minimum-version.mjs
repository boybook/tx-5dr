#!/usr/bin/env node
// Checks that every Mach-O file in a packaged macOS app runs on the minimum
// macOS version the app declares (tauri.conf.json bundle.macOS.minimumSystemVersion),
// and links nothing outside the system and the app itself.
//
// The declared minimum is what macOS enforces for the app as a whole; a native
// module built for a newer macOS still gets installed and opened on older
// systems, then fails when it loads. This keeps the declaration honest.
//
// Usage: node scripts/check-macos-minimum-version.mjs <TX-5DR.app | directory> [minimum]

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAURI_CONF = path.join(REPO_ROOT, 'packages/tauri-app/src-tauri/tauri.conf.json');

const ALLOWED_DEPENDENCY_PREFIXES = ['/usr/lib/', '/System/Library/', '@rpath/', '@loader_path/', '@executable_path/'];

export function declaredMinimumSystemVersion(confPath = TAURI_CONF) {
  const conf = JSON.parse(fs.readFileSync(confPath, 'utf8'));
  const version = conf?.bundle?.macOS?.minimumSystemVersion;
  if (!version) throw new Error(`bundle.macOS.minimumSystemVersion is not set in ${confPath}`);
  return version;
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** Thin Mach-O (either byte order) or a fat/universal container. */
export function isMachOHeader(buf) {
  if (buf.length < 8) return false;
  const magic = buf.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return true;
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    // Java class files share 0xcafebabe; their next word is a class version (>= 45),
    // a fat header's is a small architecture count.
    return buf.readUInt32BE(4) < 30;
  }
  return false;
}

/** Highest minos across all architectures, from `otool -l` output. */
export function parseMinimumVersions(otoolLoadCommands) {
  const versions = [];
  const lines = otoolLoadCommands.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const cmd = lines[i].trim();
    if (cmd === 'cmd LC_BUILD_VERSION') {
      for (let j = i + 1; j < Math.min(i + 8, lines.length); j += 1) {
        const m = lines[j].trim().match(/^minos (\S+)/);
        if (m) { versions.push(m[1]); break; }
      }
    } else if (cmd === 'cmd LC_VERSION_MIN_MACOSX') {
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j += 1) {
        const m = lines[j].trim().match(/^version (\S+)/);
        if (m) { versions.push(m[1]); break; }
      }
    }
  }
  return versions;
}

/** Linked libraries from `otool -L`, excluding the file's own install name. */
export function parseDependencies(otoolLibraries) {
  const deps = [];
  for (const line of otoolLibraries.split('\n')) {
    // Library lines are indented; architecture/file headers end with ':'.
    if (!/^\s/.test(line)) continue;
    const name = line.trim().replace(/\s+\(compatibility version.*$/, '');
    if (name) deps.push(name);
  }
  return deps;
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* walk(abs);
    else if (entry.isFile()) yield abs;
  }
}

function readHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(8);
    const n = fs.readSync(fd, buf, 0, 8, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

function ownInstallName(file) {
  try {
    return execFileSync('otool', ['-D', file], { encoding: 'utf8' })
      .split('\n').slice(1).map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export function checkMachOTree(root, minimum) {
  const failures = [];
  let checked = 0;
  for (const file of walk(root)) {
    if (!isMachOHeader(readHeader(file))) continue;
    checked += 1;
    const rel = path.relative(root, file);
    const versions = parseMinimumVersions(execFileSync('otool', ['-l', file], { encoding: 'utf8', maxBuffer: 64 << 20 }));
    if (versions.length === 0) {
      failures.push(`${rel}: no minimum macOS version recorded`);
    } else {
      const highest = versions.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));
      if (compareVersions(highest, minimum) > 0) failures.push(`${rel}: requires macOS ${highest} > declared ${minimum}`);
    }
    const own = new Set(ownInstallName(file));
    const deps = parseDependencies(execFileSync('otool', ['-L', file], { encoding: 'utf8', maxBuffer: 64 << 20 }));
    for (const dep of deps) {
      if (own.has(dep)) continue;
      if (!ALLOWED_DEPENDENCY_PREFIXES.some((p) => dep.startsWith(p))) failures.push(`${rel}: links ${dep}`);
    }
  }
  return { checked, failures };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/check-macos-minimum-version.mjs <TX-5DR.app | directory> [minimum]');
    process.exit(2);
  }
  const minimum = process.argv[3] ?? declaredMinimumSystemVersion();
  const { checked, failures } = checkMachOTree(path.resolve(target), minimum);
  if (checked === 0) {
    console.error(`No Mach-O files found under ${target}`);
    process.exit(1);
  }
  if (failures.length > 0) {
    console.error(`${failures.length} problem(s) in ${checked} Mach-O files (declared minimum macOS ${minimum}):`);
    for (const f of failures) console.error(`  ${f}`);
    process.exit(1);
  }
  console.log(`All ${checked} Mach-O files run on macOS ${minimum} and link only system or bundled libraries.`);
}
