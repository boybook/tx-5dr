#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, isBuiltin } from 'node:module';
import esbuild from 'esbuild';
import {
  RUNTIME_ARTIFACTS,
  readBundleManifest,
  requiredRuntimeFiles,
} from './lib/runtime-artifacts.mjs';

export const DEV_ONLY_OPTIONAL_EXTERNALS = new Set([
  '@statelyai/inspect',
]);

/**
 * Optional runtime fallbacks explicitly wrapped in try/catch by upstream
 * dependencies or guarded behind development-only flags. Never installed in
 * production node_modules.
 */
export const KNOWN_OPTIONAL_EXTERNALS = new Set([
  ...DEV_ONLY_OPTIONAL_EXTERNALS,
  'bufferutil',      // ws optional native accelerator inside try/catch
  'utf-8-validate',  // ws optional native validator inside try/catch
]);

export {
  BUNDLE_MANIFEST_FILE,
  RUNTIME_ARTIFACTS,
  readBundleManifest,
} from './lib/runtime-artifacts.mjs';

function walkFiles(dir, predicate, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, predicate, results);
    } else if (predicate(fullPath, entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

export function extractPackageName(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('file:')) {
    return null;
  }
  if (specifier.startsWith('node:')) return null;
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0];
}

function normalizeForPrefix(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function isWithinRoot(targetPath, realRoot) {
  const realTarget = normalizeForPrefix(fs.realpathSync(targetPath));
  const normRoot = normalizeForPrefix(realRoot);
  return realTarget === normRoot || realTarget.startsWith(`${normRoot}${path.sep}`);
}

/**
 * Resolves a specifier strictly within `appRoot` (never allowing Node to walk
 * above `appRoot` into the monorepo root `node_modules`).
 */
export function resolveSpecifierStrictlyInApp(specifier, fromFile, appRoot) {
  if (!specifier || isBuiltin(specifier)) {
    return { ok: true, kind: 'builtin' };
  }
  if (KNOWN_OPTIONAL_EXTERNALS.has(specifier)) {
    return { ok: true, kind: 'optional' };
  }
  if (specifier.startsWith('file:')) {
    return { ok: true, kind: 'file-url' };
  }

  const realAppRoot = fs.realpathSync(appRoot);

  // Relative import/require
  if (specifier.startsWith('.')) {
    const base = path.resolve(path.dirname(fromFile), specifier);
    const candidates = [
      base,
      `${base}.js`,
      `${base}.mjs`,
      `${base}.cjs`,
      `${base}.json`,
      path.join(base, 'index.js'),
      path.join(base, 'index.mjs'),
      path.join(base, 'index.cjs'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && isWithinRoot(candidate, realAppRoot)) {
        return { ok: true, kind: 'relative', resolved: candidate };
      }
    }
    return { ok: false, reason: `Relative target not found inside appRoot: ${specifier}` };
  }

  const pkgName = extractPackageName(specifier);
  if (!pkgName) {
    return { ok: false, reason: `Unsupported specifier: ${specifier}` };
  }

  // Locate package directory walking up ONLY until appRoot (never above appRoot!)
  let pkgDir = null;
  let cursor = path.dirname(fromFile);
  while (true) {
    const candidate = path.join(cursor, 'node_modules', pkgName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      pkgDir = candidate;
      break;
    }
    if (path.resolve(cursor) === path.resolve(appRoot)) break;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  if (!pkgDir) {
    return {
      ok: false,
      reason: `Package "${pkgName}" (specifier "${specifier}") is missing from packaged app/node_modules`,
    };
  }

  if (!isWithinRoot(pkgDir, realAppRoot)) {
    return {
      ok: false,
      reason: `Package "${pkgName}" resolved outside packaged appRoot (${pkgDir})`,
    };
  }

  // Try Node's native resolver anchored at fromFile, but strictly verify the
  // resolved path remains inside appRoot. For ESM-only packages with `exports`,
  // fallback to checking package.json `exports` / `module` / `main`.
  const req = createRequire(fromFile);
  try {
    const resolved = req.resolve(specifier);
    if (!isWithinRoot(resolved, realAppRoot)) {
      return {
        ok: false,
        reason: `Specifier "${specifier}" escaped appRoot to ${resolved}`,
      };
    }
    return { ok: true, kind: 'package', resolved };
  } catch {
    // Fallback for ESM-only packages where createRequire.resolve doesn't match "import" condition
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    const subpath = specifier === pkgName ? '.' : `./${specifier.slice(pkgName.length + 1)}`;
    const resolvedSubpath = resolvePackageSubpath(pkgDir, pkgJson, subpath);
    if (resolvedSubpath && fs.existsSync(resolvedSubpath) && isWithinRoot(resolvedSubpath, realAppRoot)) {
      return { ok: true, kind: 'package-esm', resolved: resolvedSubpath };
    }
    return {
      ok: false,
      reason: `Specifier "${specifier}" exists in package "${pkgName}" but subpath "${subpath}" could not be resolved inside ${pkgDir}`,
    };
  }
}

function pickExportTarget(target) {
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) {
    for (const item of target) {
      const picked = pickExportTarget(item);
      if (picked) return picked;
    }
    return null;
  }
  if (target && typeof target === 'object') {
    for (const key of ['node', 'import', 'default', 'require']) {
      if (key in target) {
        const picked = pickExportTarget(target[key]);
        if (picked) return picked;
      }
    }
  }
  return null;
}

function resolvePackageSubpath(pkgDir, pkgJson, subpath) {
  if (pkgJson.exports) {
    if (typeof pkgJson.exports === 'string') {
      return subpath === '.' ? path.join(pkgDir, pkgJson.exports) : null;
    }
    if (typeof pkgJson.exports === 'object') {
      if (subpath in pkgJson.exports) {
        const target = pickExportTarget(pkgJson.exports[subpath]);
        return target ? path.join(pkgDir, target) : null;
      }
      // Wildcard export match (e.g. "./*": "./dist/*")
      for (const [pattern, targetDef] of Object.entries(pkgJson.exports)) {
        const starIdx = pattern.indexOf('*');
        if (starIdx === -1) continue;
        const prefix = pattern.slice(0, starIdx);
        const suffix = pattern.slice(starIdx + 1);
        if (subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
          const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
          const target = pickExportTarget(targetDef);
          if (target) {
            return path.join(pkgDir, target.replace('*', matched));
          }
        }
      }
      if (subpath === '.' && !Object.keys(pkgJson.exports).some((k) => k.startsWith('.'))) {
        const target = pickExportTarget(pkgJson.exports);
        return target ? path.join(pkgDir, target) : null;
      }
    }
  }
  if (subpath === '.') {
    const entry = pkgJson.module || pkgJson.main || 'index.js';
    return path.join(pkgDir, entry);
  }
  const direct = path.join(pkgDir, subpath);
  for (const candidate of [direct, `${direct}.js`, `${direct}.mjs`, `${direct}.cjs`, path.join(direct, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/**
 * Uses esbuild's AST parser (`bundle: false, write: false, metafile: true`) to
 * extract every real import / export-from / dynamic-import / require /
 * require.resolve specifier from emitted JS files on disk (zero comment or
 * string-template false positives), plus custom `createRequire` aliases like
 * `requireHostDependency('...')`.
 */
export async function scanJsFilesAst(jsFiles) {
  const fileSpecifiers = new Map();
  if (jsFiles.length === 0) return fileSpecifiers;

  const entryPoints = {};
  const outToSrc = new Map();
  jsFiles.forEach((absPath, idx) => {
    const key = `f${idx}`;
    entryPoints[key] = absPath;
    outToSrc.set(`${key}.js`, absPath);
  });

  const result = await esbuild.build({
    entryPoints,
    outdir: os.tmpdir(),
    bundle: false,
    write: false,
    metafile: true,
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });

  for (const [outRel, outInfo] of Object.entries(result.metafile?.outputs || {})) {
    const srcAbs = outToSrc.get(path.basename(outRel));
    if (!srcAbs) continue;
    const specs = new Set();
    for (const imp of outInfo.imports || []) {
      if (imp.path) specs.add(imp.path);
    }
    fileSpecifiers.set(srcAbs, specs);
  }

  // Also scan for custom createRequire alias calls (e.g. requireHostDependency('hamlib'))
  const customAliasRe = /\brequireHostDependency(?:\.resolve)?\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;
  for (const file of jsFiles) {
    const source = fs.readFileSync(file, 'utf8');
    let match;
    while ((match = customAliasRe.exec(source)) !== null) {
      if (!fileSpecifiers.has(file)) fileSpecifiers.set(file, new Set());
      fileSpecifiers.get(file).add(match[1]);
    }
  }

  return fileSpecifiers;
}

/**
 * Audits a staged or packaged `app/` directory to guarantee that:
 *  1. Every external import/require in bundled runtime code resolves STRICTLY
 *     inside `appRoot/node_modules` (zero ancestor node_modules fallback).
 *  2. Every expected worker entry & runtime asset file exists on disk.
 *  3. No duplicate unbundled workspace bloat or broken relative imports remain.
 */
export async function auditPackagedApp(appRoot, options = {}) {
  const { metafiles = [], expectedServerWorkers = [] } = options;
  // The manifest written by stage-runtime-app.mjs describes the layout; app
  // roots without one are checked as Desktop App resources.
  const layout = options.layout ?? readBundleManifest(appRoot) ?? { artifact: 'tauri', ...RUNTIME_ARTIFACTS.tauri };
  const errors = [];
  let checkedFiles = 0;
  let checkedSpecifiers = 0;

  // 1. Verify esbuild metafiles (100% AST-accurate when called during staging)
  for (const { metafile, cwd } of metafiles) {
    if (!metafile || !metafile.outputs) continue;
    for (const [outRel, outInfo] of Object.entries(metafile.outputs)) {
      const outAbs = path.resolve(cwd, outRel);
      if (!fs.existsSync(outAbs)) continue;
      for (const imp of outInfo.imports || []) {
        if (!imp.path) continue;
        if (!imp.external && imp.path.startsWith('.')) {
          const targetAbs = path.resolve(cwd, imp.path);
          if (!fs.existsSync(targetAbs)) {
            errors.push(`[metafile] Missing chunk ${imp.path} referenced by ${path.relative(appRoot, outAbs)}`);
          }
          continue;
        }
        if (imp.external) {
          checkedSpecifiers += 1;
          const res = resolveSpecifierStrictlyInApp(imp.path, outAbs, appRoot);
          if (!res.ok) {
            errors.push(`[metafile] ${path.relative(appRoot, outAbs)} -> ${res.reason}`);
          }
        }
      }
    }
  }

  // 2. AST-scan emitted runtime JS files on disk (catches createRequire calls and
  //    works standalone inside smoke-packaged-server.mjs without build metafiles)
  const scanRoots = [
    path.join(appRoot, 'packages', 'server', 'dist'),
    path.join(appRoot, 'packages', 'desktop-supervisor', 'dist'),
    path.join(appRoot, 'packages', 'client-tools', 'src'),
    path.join(appRoot, 'node_modules', '@tx5dr'),
  ];

  const allJsFiles = [];
  for (const scanRoot of scanRoots) {
    const jsFiles = walkFiles(scanRoot, (fullPath, name) => {
      if (!/\.(js|mjs|cjs)$/.test(name)) return false;
      const rel = path.relative(scanRoot, fullPath).split(path.sep);
      if (rel.includes('ui') || rel.includes('contest-logbook-ui')) return false;
      return true;
    });
    allJsFiles.push(...jsFiles);
  }

  const astSpecifiers = await scanJsFilesAst(allJsFiles);
  for (const file of allJsFiles) {
    checkedFiles += 1;
    const specifiers = astSpecifiers.get(file) || new Set();
    for (const spec of specifiers) {
      checkedSpecifiers += 1;
      const res = resolveSpecifierStrictlyInApp(spec, file, appRoot);
      if (!res.ok) {
        errors.push(`[ast-scan] ${path.relative(appRoot, file)} -> ${res.reason}`);
      }
    }
  }

  // 3. Verify required runtime files & worker entries exist
  const requiredFiles = requiredRuntimeFiles(layout);

  for (const workerFile of expectedServerWorkers) {
    requiredFiles.push(`packages/server/dist/${workerFile}`);
  }

  for (const rel of requiredFiles) {
    const abs = path.join(appRoot, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`[required] Missing packaged runtime file: ${rel}`);
    }
  }

  // 4. Verify every worker entry referenced by packages/server/dist/ exists on disk
  const serverDist = path.join(appRoot, 'packages', 'server', 'dist');
  const workerNamePattern = /['"]\.?\/?([a-z0-9-]+-worker-entry\.js)['"]/g;
  const serverJsFiles = walkFiles(serverDist, (_, name) => name.endsWith('.js'));
  const referencedWorkers = new Set();
  for (const file of serverJsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = workerNamePattern.exec(src)) !== null) {
      referencedWorkers.add(m[1]);
    }
  }
  for (const workerName of referencedWorkers) {
    const workerAbs = path.join(serverDist, workerName);
    if (!fs.existsSync(workerAbs)) {
      errors.push(`[worker] Server references "${workerName}" but ${path.relative(appRoot, workerAbs)} does not exist`);
    }
  }

  if (errors.length > 0) {
    const uniqueErrors = [...new Set(errors)];
    throw new Error(
      `Packaged app dependency audit FAILED (${uniqueErrors.length} issue(s)):\n`
      + uniqueErrors.map((e) => `  - ${e}`).join('\n'),
    );
  }

  return {
    artifact: layout.artifact,
    checkedFiles,
    checkedSpecifiers,
    verifiedWorkers: [...referencedWorkers].sort(),
  };
}

/**
 * Copies packaged `resources/{app,bin,models}` into an isolated directory under
 * `os.tmpdir()` (outside the git repository tree) so Node cannot accidentally
 * resolve missing dependencies from ancestor monorepo `node_modules`.
 */
export function copyResourcesToIsolatedTempDir(resourcesDir, prefix = 'tx5dr-isolated-app-') {
  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  for (const sub of ['app', 'bin', 'models']) {
    const src = path.join(resourcesDir, sub);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(tempRoot, sub), { recursive: true, verbatimSymlinks: false });
    }
  }
  return tempRoot;
}

/**
 * Copies a whole bundled app directory (Linux `/usr/share/tx5dr`, Android or
 * Docker app root) into an isolated directory under `os.tmpdir()`, returning
 * the copied app root. Tauri resources use `copyResourcesToIsolatedTempDir`.
 */
export function copyAppRootToIsolatedTempDir(appRoot, prefix = 'tx5dr-isolated-app-') {
  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const isolatedAppRoot = path.join(tempRoot, 'app');
  fs.cpSync(appRoot, isolatedAppRoot, { recursive: true, verbatimSymlinks: false });
  return { tempRoot, appRoot: isolatedAppRoot };
}

export function collectDirectoryStats(rootDir) {
  let files = 0;
  let bytes = 0;
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        files += 1;
        bytes += fs.lstatSync(full).size;
      }
    }
  }
  walk(rootDir);
  return { files, bytes };
}
