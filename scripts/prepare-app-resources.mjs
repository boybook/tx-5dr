#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import {
  DEV_ONLY_OPTIONAL_EXTERNALS,
  auditPackagedApp,
  collectDirectoryStats,
} from './app-packaging-audit.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGE_ROOT = path.join(PROJECT_ROOT, 'packages', 'tauri-app', 'src-tauri', 'staged-resources');

const RUNTIME_WORKSPACES = [
  'builtin-plugins',
  'client-tools',
  'contracts',
  'core',
  'desktop-supervisor',
  'plugin-api',
  'rigctld-server',
  'server',
];

/**
 * Host contract packages that MUST remain resolvable in `app/node_modules/@tx5dr/*`
 * (used by external user-installed plugins and runtime UI asset lookup).
 */
const HOST_CONTRACT_WORKSPACES = new Set([
  '@tx5dr/contracts',
  '@tx5dr/core',
  '@tx5dr/plugin-api',
  '@tx5dr/builtin-plugins',
]);

/**
 * Narrow, explicitly justified pure-JS npm packages kept external to esbuild:
 * - `pngjs`: loaded directly by shared `scripts/smoke-image-radio.cjs`
 *   (also shared with Docker image smoke checks).
 */
const EXPLICIT_EXTERNAL_PACKAGES = new Set([
  'pngjs',
]);

/**
 * Safe ESM CJS-compat banner: allows bundled CJS libraries inside ESM bundles
 * to call `require(...)` via Node's `createRequire(import.meta.url)` without
 * declaring a lexical `const require` that would collide with module-scoped
 * `const require = createRequire(import.meta.url)` in server source files.
 */
const ESM_CJS_COMPAT_BANNER = [
  "import { createRequire as __tx5drCreateRequire } from 'node:module';",
  "if (typeof globalThis.require !== 'function') {",
  '  globalThis.require = __tx5drCreateRequire(import.meta.url);',
  '}',
].join('\n');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = 'true';
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function rmrf(target) {
  try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* ignore */ }
}

function findAndRemoveDirs(rootDir, targetName) {
  try {
    if (!fs.existsSync(rootDir)) return;
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      const fullPath = path.join(rootDir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === targetName) rmrf(fullPath);
      else findAndRemoveDirs(fullPath, targetName);
    }
  } catch { /* ignore */ }
}

function removeFilesByExt(dir, ext) {
  try {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) removeFilesByExt(fullPath, ext);
      else if (entry.name.endsWith(ext)) {
        try { fs.unlinkSync(fullPath); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
}

function removeFilesByPrefix(dir, prefix) {
  const lower = prefix.toLowerCase();
  try {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) removeFilesByPrefix(fullPath, prefix);
      else if (entry.name.toLowerCase().startsWith(lower)) {
        try { fs.unlinkSync(fullPath); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
}

function findFilesByExt(dir, ext) {
  const results = [];
  try {
    if (!fs.existsSync(dir)) return results;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) results.push(...findFilesByExt(fullPath, ext));
      else if (entry.name.endsWith(ext)) results.push(fullPath);
    }
  } catch { /* ignore */ }
  return results;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function resolvePackageDir(pkgName, fromDir) {
  const nmRoot = path.join(PROJECT_ROOT, 'node_modules');
  let cursor = fromDir;
  while (true) {
    const candidate = path.join(cursor, 'node_modules', pkgName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const rootCandidate = path.join(nmRoot, pkgName);
  if (fs.existsSync(path.join(rootCandidate, 'package.json'))) return rootCandidate;
  return null;
}

function hasNativeOrBinaryArtifacts(pkgDir) {
  let found = false;
  function walk(dir, depth = 0) {
    if (found || depth > 6) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === 'node_modules') continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'prebuilds') {
          found = true;
          return;
        }
        walk(fullPath, depth + 1);
      } else if (
        /\.(node|dylib|dll|wasm|onnx)$/.test(entry.name)
        || /\.so(\.\d+)*$/.test(entry.name)
        || entry.name === 'binding.gyp'
      ) {
        found = true;
        return;
      }
    }
  }
  walk(pkgDir);
  return found;
}

function isForeignNapiPlatformPackage(pkgName, platform, arch) {
  for (const prefix of ['rasterwave-node-', 'rubato-fft-node-']) {
    if (!pkgName.startsWith(prefix)) continue;
    const expected = platform === 'darwin'
      ? `${prefix}darwin-${arch}`
      : platform === 'linux'
        ? `${prefix}linux-${arch}-gnu`
        : `${prefix}win32-${arch}-msvc`;
    return pkgName !== expected;
  }
  return false;
}

/**
 * Automatically traverses the runtime dependency graph starting from workspace
 * manifests, classifies native/binary packages (and any wrapper package that
 * transitively depends on a native binary), merges dynamic `check-native-modules`
 * preflight targets, and computes the exact external package allowlist.
 */
async function resolveRuntimeExternals(platform, arch) {
  const checkNativePath = path.join(PROJECT_ROOT, 'packages', 'server', 'dist', 'scripts', 'check-native-modules.js');
  const checkNativeMod = await import(pathToFileURL(checkNativePath).href);
  const preflightNativeModules = Array.isArray(checkNativeMod.NATIVE_MODULES)
    ? checkNativeMod.NATIVE_MODULES
    : [];

  const graph = new Map(); // realDir -> { name, realDir, directNative, children: Set<realDir> }
  const nameToDirs = new Map();

  function visit(pkgName, fromDir) {
    if (pkgName.startsWith('@tx5dr/')) return null;
    if (isForeignNapiPlatformPackage(pkgName, platform, arch)) return null;
    const dir = resolvePackageDir(pkgName, fromDir);
    if (!dir) return null;
    const realDir = fs.realpathSync(dir);
    if (!nameToDirs.has(pkgName)) nameToDirs.set(pkgName, new Set());
    nameToDirs.get(pkgName).add(realDir);

    if (graph.has(realDir)) return realDir;
    const pkgJson = readJson(path.join(realDir, 'package.json')) || {};
    const node = {
      name: pkgName,
      realDir,
      directNative: hasNativeOrBinaryArtifacts(realDir),
      children: new Set(),
    };
    graph.set(realDir, node);

    const deps = {
      ...(pkgJson.dependencies || {}),
      ...(pkgJson.optionalDependencies || {}),
    };
    for (const depName of Object.keys(deps)) {
      const childDir = visit(depName, realDir);
      if (childDir) node.children.add(childDir);
    }
    return realDir;
  }

  for (const ws of RUNTIME_WORKSPACES) {
    const wsDir = path.join(PROJECT_ROOT, 'packages', ws);
    const pkgJson = readJson(path.join(wsDir, 'package.json')) || {};
    const deps = {
      ...(pkgJson.dependencies || {}),
      ...(pkgJson.optionalDependencies || {}),
    };
    for (const depName of Object.keys(deps)) {
      visit(depName, wsDir);
    }
  }

  for (const modName of [...preflightNativeModules, ...EXPLICIT_EXTERNAL_PACKAGES]) {
    visit(modName, path.join(PROJECT_ROOT, 'packages', 'server'));
  }

  // Propagate native flag upwards so wrapper packages (rasterwave-node,
  // rubato-fft-node, serialport, etc.) are automatically externalized too.
  const transitiveNativeCache = new Map();
  function isTransitivelyNative(realDir, stack = new Set()) {
    if (transitiveNativeCache.has(realDir)) return transitiveNativeCache.get(realDir);
    if (stack.has(realDir)) return false;
    stack.add(realDir);
    const node = graph.get(realDir);
    let result = node.directNative;
    for (const child of node.children) {
      if (isTransitivelyNative(child, stack)) result = true;
    }
    transitiveNativeCache.set(realDir, result);
    return result;
  }
  for (const realDir of graph.keys()) isTransitivelyNative(realDir);

  const seedExternalNames = new Set([
    ...preflightNativeModules,
    ...EXPLICIT_EXTERNAL_PACKAGES,
  ]);
  for (const [realDir, node] of graph.entries()) {
    if (isTransitivelyNative(realDir)) {
      seedExternalNames.add(node.name);
    }
  }

  // Compute full transitive dependency closure of external npm packages
  const allowlistDirs = new Set();
  const allowlistTopLevelNames = new Set();

  function addClosure(realDir) {
    if (allowlistDirs.has(realDir)) return;
    allowlistDirs.add(realDir);
    const node = graph.get(realDir);
    allowlistTopLevelNames.add(node.name);
    for (const child of node.children) {
      addClosure(child);
    }
  }

  for (const pkgName of seedExternalNames) {
    const dirs = nameToDirs.get(pkgName);
    if (!dirs) continue;
    for (const realDir of dirs) {
      addClosure(realDir);
    }
  }

  return {
    externalNpmNames: [...allowlistTopLevelNames].sort(),
    seedExternalNames: [...seedExternalNames].sort(),
    allowlistDirs,
    graph,
  };
}

function discoverServerWorkerEntries() {
  const serverSrc = path.join(PROJECT_ROOT, 'packages', 'server', 'src');
  const serverDist = path.join(PROJECT_ROOT, 'packages', 'server', 'dist');
  const workers = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'fixtures') continue;
        walk(fullPath);
      } else if (entry.name.endsWith('-worker-entry.ts')) {
        const relTs = path.relative(serverSrc, fullPath);
        const relJs = relTs.replace(/\.ts$/, '.js');
        const distPath = path.join(serverDist, relJs);
        if (!fs.existsSync(distPath)) {
          throw new Error(`Missing compiled worker entry ${distPath} for ${relTs}. Run yarn build first.`);
        }
        const basename = path.basename(distPath);
        workers.push({
          basename,
          nameWithoutExt: basename.slice(0, -'.js'.length),
          absPath: distPath,
        });
      }
    }
  }
  walk(serverSrc);
  return workers.sort((a, b) => a.basename.localeCompare(b.basename));
}

async function bundleRuntimeWorkspaces(appRoot, externalNpmNames) {
  console.log('Bundling pure-JS runtime workspaces with esbuild...');
  const metafiles = [];
  const commonExternals = [
    ...externalNpmNames,
    ...HOST_CONTRACT_WORKSPACES,
    ...DEV_ONLY_OPTIONAL_EXTERNALS,
  ];

  const commonBuildOpts = {
    bundle: true,
    platform: 'node',
    target: 'node20',
    metafile: true,
    logLevel: 'warning',
    logOverride: { 'package.json': 'silent' },
  };
  fs.mkdirSync(path.join(appRoot, 'packages'), { recursive: true });
  fs.copyFileSync(path.join(PROJECT_ROOT, 'package.json'), path.join(appRoot, 'package.json'));

  // 1. @tx5dr/server (index + all auto-discovered *-worker-entry.js flat in dist/)
  const serverWorkers = discoverServerWorkerEntries();
  const serverDst = path.join(appRoot, 'packages', 'server');
  const serverDistDst = path.join(serverDst, 'dist');
  fs.mkdirSync(serverDistDst, { recursive: true });
  fs.copyFileSync(
    path.join(PROJECT_ROOT, 'packages', 'server', 'package.json'),
    path.join(serverDst, 'package.json'),
  );

  const serverEntryPoints = {
    index: path.join(PROJECT_ROOT, 'packages', 'server', 'dist', 'index.js'),
  };
  for (const worker of serverWorkers) {
    if (worker.nameWithoutExt in serverEntryPoints) {
      throw new Error(`Duplicate worker entrypoint name: ${worker.basename}`);
    }
    serverEntryPoints[worker.nameWithoutExt] = worker.absPath;
  }

  const serverResult = await esbuild.build({
    ...commonBuildOpts,
    entryPoints: serverEntryPoints,
    outdir: serverDistDst,
    format: 'esm',
    splitting: true,
    chunkNames: 'chunk-[hash]',
    external: commonExternals,
    banner: { js: ESM_CJS_COMPAT_BANNER },
  });
  metafiles.push({ metafile: serverResult.metafile, cwd: PROJECT_ROOT });

  // Standalone server preflight script (keep self-contained so it shares no chunks)
  const checkNativeOutDir = path.join(serverDistDst, 'scripts');
  fs.mkdirSync(checkNativeOutDir, { recursive: true });
  const checkNativeResult = await esbuild.build({
    ...commonBuildOpts,
    entryPoints: [path.join(PROJECT_ROOT, 'packages', 'server', 'dist', 'scripts', 'check-native-modules.js')],
    outfile: path.join(checkNativeOutDir, 'check-native-modules.js'),
    format: 'esm',
    external: commonExternals,
  });
  metafiles.push({ metafile: checkNativeResult.metafile, cwd: PROJECT_ROOT });

  // Copy buildInfo.json verbatim (read by desktop-supervisor, smoke-packaged-server, verify-app-build-identity)
  const buildInfoSrc = path.join(PROJECT_ROOT, 'packages', 'server', 'dist', 'generated', 'buildInfo.json');
  const buildInfoDst = path.join(serverDistDst, 'generated', 'buildInfo.json');
  fs.mkdirSync(path.dirname(buildInfoDst), { recursive: true });
  fs.copyFileSync(buildInfoSrc, buildInfoDst);

  // 2. @tx5dr/desktop-supervisor (CJS: index.js + nativeRuntime.js)
  const supervisorDst = path.join(appRoot, 'packages', 'desktop-supervisor');
  const supervisorDistDst = path.join(supervisorDst, 'dist');
  fs.mkdirSync(supervisorDistDst, { recursive: true });
  fs.copyFileSync(
    path.join(PROJECT_ROOT, 'packages', 'desktop-supervisor', 'package.json'),
    path.join(supervisorDst, 'package.json'),
  );

  for (const entryName of ['index.js', 'nativeRuntime.js']) {
    const res = await esbuild.build({
      ...commonBuildOpts,
      entryPoints: [path.join(PROJECT_ROOT, 'packages', 'desktop-supervisor', 'dist', entryName)],
      outfile: path.join(supervisorDistDst, entryName),
      format: 'cjs',
      external: externalNpmNames,
    });
    metafiles.push({ metafile: res.metafile, cwd: PROJECT_ROOT });
  }

  // 3. @tx5dr/client-tools (ESM: proxy.js + remote-gateway.js)
  const clientToolsDst = path.join(appRoot, 'packages', 'client-tools');
  const clientToolsSrcDst = path.join(clientToolsDst, 'src');
  fs.mkdirSync(clientToolsSrcDst, { recursive: true });
  fs.copyFileSync(
    path.join(PROJECT_ROOT, 'packages', 'client-tools', 'package.json'),
    path.join(clientToolsDst, 'package.json'),
  );

  for (const entryName of ['proxy.js', 'remote-gateway.js']) {
    const res = await esbuild.build({
      ...commonBuildOpts,
      entryPoints: [path.join(PROJECT_ROOT, 'packages', 'client-tools', 'src', entryName)],
      outfile: path.join(clientToolsSrcDst, entryName),
      format: 'esm',
      external: externalNpmNames,
    });
    metafiles.push({ metafile: res.metafile, cwd: PROJECT_ROOT });
  }

  // 4. @tx5dr/web (already Vite-bundled static assets)
  const webDst = path.join(appRoot, 'packages', 'web');
  fs.mkdirSync(webDst, { recursive: true });
  fs.copyFileSync(
    path.join(PROJECT_ROOT, 'packages', 'web', 'package.json'),
    path.join(webDst, 'package.json'),
  );
  fs.cpSync(
    path.join(PROJECT_ROOT, 'packages', 'web', 'dist'),
    path.join(webDst, 'dist'),
    { recursive: true },
  );

  // 5. Public Host contract packages inside app/node_modules/@tx5dr/*
  //    (single canonical copy — NOT duplicated in app/packages/*)
  const tx5drNm = path.join(appRoot, 'node_modules', '@tx5dr');
  fs.mkdirSync(tx5drNm, { recursive: true });

  // 5a. @tx5dr/contracts (bundles zod cleanly into single ESM file)
  const contractsDst = path.join(tx5drNm, 'contracts');
  fs.mkdirSync(path.join(contractsDst, 'dist'), { recursive: true });
  fs.copyFileSync(
    path.join(PROJECT_ROOT, 'packages', 'contracts', 'package.json'),
    path.join(contractsDst, 'package.json'),
  );
  const contractsRes = await esbuild.build({
    ...commonBuildOpts,
    entryPoints: [path.join(PROJECT_ROOT, 'packages', 'contracts', 'dist', 'index.js')],
    outfile: path.join(contractsDst, 'dist', 'index.js'),
    format: 'esm',
    external: externalNpmNames,
    banner: { js: ESM_CJS_COMPAT_BANNER },
  });
  metafiles.push({ metafile: contractsRes.metafile, cwd: PROJECT_ROOT });

  // 5b. @tx5dr/core (bundles adif-parser-ts, eventemitter3, dxcc.json, cty-data; keeps @tx5dr/contracts external)
  const coreDst = path.join(tx5drNm, 'core');
  fs.mkdirSync(path.join(coreDst, 'dist'), { recursive: true });
  fs.copyFileSync(
    path.join(PROJECT_ROOT, 'packages', 'core', 'package.json'),
    path.join(coreDst, 'package.json'),
  );
  const coreRes = await esbuild.build({
    ...commonBuildOpts,
    entryPoints: [path.join(PROJECT_ROOT, 'packages', 'core', 'dist', 'index.js')],
    outfile: path.join(coreDst, 'dist', 'index.js'),
    format: 'esm',
    external: ['@tx5dr/contracts', ...externalNpmNames],
    banner: { js: ESM_CJS_COMPAT_BANNER },
  });
  metafiles.push({ metafile: coreRes.metafile, cwd: PROJECT_ROOT });

  // 5c. @tx5dr/plugin-api (all public subpath exports + ui.css + contest-logbook-ui/)
  const pluginApiSrc = path.join(PROJECT_ROOT, 'packages', 'plugin-api');
  const pluginApiDst = path.join(tx5drNm, 'plugin-api');
  fs.mkdirSync(path.join(pluginApiDst, 'dist'), { recursive: true });
  fs.copyFileSync(path.join(pluginApiSrc, 'package.json'), path.join(pluginApiDst, 'package.json'));

  const pluginApiRes = await esbuild.build({
    ...commonBuildOpts,
    entryPoints: {
      index: path.join(pluginApiSrc, 'dist', 'index.js'),
      'testing/index': path.join(pluginApiSrc, 'dist', 'testing', 'index.js'),
      'toolkit/index': path.join(pluginApiSrc, 'dist', 'toolkit', 'index.js'),
      'toolkit/contest/index': path.join(pluginApiSrc, 'dist', 'toolkit', 'contest', 'index.js'),
      'ft8/index': path.join(pluginApiSrc, 'dist', 'ft8', 'index.js'),
    },
    outdir: path.join(pluginApiDst, 'dist'),
    format: 'esm',
    splitting: true,
    chunkNames: 'chunk-[hash]',
    external: ['@tx5dr/contracts', '@tx5dr/core', ...externalNpmNames],
    banner: { js: ESM_CJS_COMPAT_BANNER },
  });
  metafiles.push({ metafile: pluginApiRes.metafile, cwd: PROJECT_ROOT });

  fs.copyFileSync(
    path.join(pluginApiSrc, 'dist', 'ui.css'),
    path.join(pluginApiDst, 'dist', 'ui.css'),
  );
  const contestUiSrc = path.join(pluginApiSrc, 'dist', 'contest-logbook-ui');
  if (fs.existsSync(contestUiSrc)) {
    fs.cpSync(contestUiSrc, path.join(pluginApiDst, 'dist', 'contest-logbook-ui'), { recursive: true });
  }

  // 5d. @tx5dr/builtin-plugins (each plugin bundled at dist/<plugin>/index.js so
  //     path.dirname(fileURLToPath(import.meta.url)) always resolves its own ui/ folder!)
  const builtinSrc = path.join(PROJECT_ROOT, 'packages', 'builtin-plugins');
  const builtinDst = path.join(tx5drNm, 'builtin-plugins');
  const builtinDistSrc = path.join(builtinSrc, 'dist');
  const builtinDistDst = path.join(builtinDst, 'dist');
  fs.mkdirSync(builtinDistDst, { recursive: true });
  fs.copyFileSync(path.join(builtinSrc, 'package.json'), path.join(builtinDst, 'package.json'));
  fs.copyFileSync(path.join(builtinDistSrc, 'index.js'), path.join(builtinDistDst, 'index.js'));

  const builtinIndexSource = fs.readFileSync(path.join(builtinDistSrc, 'index.js'), 'utf8');
  const builtinEntries = [
    ...new Set(
      Array.from(builtinIndexSource.matchAll(/from\s+['"]\.\/([^/'"]+)\/index\.js['"]/g), (m) => m[1]),
    ),
  ].sort();
  if (builtinEntries.length === 0) {
    throw new Error('Failed to discover any active builtin plugins from packages/builtin-plugins/dist/index.js');
  }

  for (const pluginDirName of builtinEntries) {
    const srcPluginDir = path.join(builtinDistSrc, pluginDirName);
    const dstPluginDir = path.join(builtinDistDst, pluginDirName);
    fs.mkdirSync(dstPluginDir, { recursive: true });

    const pluginRes = await esbuild.build({
      ...commonBuildOpts,
      entryPoints: [path.join(srcPluginDir, 'index.js')],
      outfile: path.join(dstPluginDir, 'index.js'),
      format: 'esm',
      external: ['@tx5dr/plugin-api', '@tx5dr/contracts', '@tx5dr/core', ...externalNpmNames],
      banner: { js: ESM_CJS_COMPAT_BANNER },
    });
    metafiles.push({ metafile: pluginRes.metafile, cwd: PROJECT_ROOT });

    const uiSrc = path.join(srcPluginDir, 'ui');
    if (fs.existsSync(uiSrc)) {
      fs.cpSync(uiSrc, path.join(dstPluginDir, 'ui'), { recursive: true });
    }
  }

  console.log(
    `Bundled server (index + ${serverWorkers.length} workers + check-native-modules), `
    + `desktop-supervisor, client-tools, Host contracts, and ${builtinEntries.length} builtin plugins.`,
  );

  return {
    metafiles,
    serverWorkers: serverWorkers.map((w) => w.basename),
  };
}

function copyAllowlistedNodeModules(appRoot, externalsInfo, platform, arch) {
  console.log(
    `Staging allowlisted external node_modules (${externalsInfo.externalNpmNames.length} packages; `
    + `seed externals: ${externalsInfo.seedExternalNames.join(', ')})...`,
  );
  const srcNm = path.join(PROJECT_ROOT, 'node_modules');
  const dstNm = path.join(appRoot, 'node_modules');
  fs.mkdirSync(dstNm, { recursive: true });

  // Copy top-level allowlisted packages from root node_modules (preserving any
  // nested package-local node_modules so version-conflict pins remain intact).
  for (const pkgName of externalsInfo.externalNpmNames) {
    const srcPkg = path.join(srcNm, ...pkgName.split('/'));
    if (!fs.existsSync(srcPkg)) continue;
    const dstPkg = path.join(dstNm, ...pkgName.split('/'));
    fs.mkdirSync(path.dirname(dstPkg), { recursive: true });
    fs.cpSync(srcPkg, dstPkg, { recursive: true, dereference: true });
  }

  // Also ensure any allowlisted package that existed ONLY inside a workspace's
  // nested node_modules (not hoisted to root node_modules) is copied too.
  for (const realDir of externalsInfo.allowlistDirs) {
    const node = externalsInfo.graph.get(realDir);
    if (!node) continue;
    const dstPkg = path.join(dstNm, ...node.name.split('/'));
    if (!fs.existsSync(dstPkg)) {
      fs.mkdirSync(path.dirname(dstPkg), { recursive: true });
      fs.cpSync(realDir, dstPkg, { recursive: true, dereference: true });
    }
  }

  // Clean native C++ build sources, test/docs, maps, and foreign prebuilds.
  for (const target of [
    ['audify', 'vendor'], ['audify', 'src'], ['audify', 'binding.gyp'],
    ['naudiodon2', 'src'], ['naudiodon2', 'binding.gyp'],
    ['node-datachannel', 'src'], ['node-datachannel', 'CMakeLists.txt'],
    ['node-datachannel', 'BULDING.md'], ['node-datachannel', 'rollup.config.mjs'],
  ]) {
    rmrf(path.join(dstNm, ...target));
  }
  for (const dirName of ['Debug', 'CMakeFiles', '.npm', 'test', 'tests', '__tests__', 'docs', 'doc', 'example', 'examples', '.github']) {
    findAndRemoveDirs(dstNm, dirName);
  }
  removeFilesByExt(dstNm, '.map');
  removeFilesByExt(dstNm, '.d.ts');
  removeFilesByExt(dstNm, '.d.ts.map');
  for (const prefix of ['README', 'CHANGELOG', 'HISTORY', '.eslintrc', 'tsconfig', '.prettierrc']) {
    removeFilesByPrefix(dstNm, prefix);
  }

  cleanPlatformPrebuilds(dstNm, platform, arch);
  assertPackagedImageRadioRuntime(dstNm, platform, arch);
}

function isMatchingPrebuildDir(dirName, platform, arch) {
  const prefix = `${platform}-`;
  if (!dirName.startsWith(prefix)) return false;
  const archTokens = dirName.slice(prefix.length).split('+');
  return archTokens.includes(arch);
}

function findPrebuildsDirs(rootDir) {
  const results = [];
  function walk(dir, depth = 0) {
    if (depth > 5) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.name === 'prebuilds') {
        results.push(fullPath);
      } else {
        walk(fullPath, depth + 1);
      }
    }
  }
  walk(rootDir);
  return results;
}

function cleanPlatformPrebuilds(nm, platform, arch) {
  console.log(`Cleaning foreign platform prebuilds for ${platform}-${arch}...`);
  const wsjtxPrebuilds = path.join(nm, 'wsjtx-lib', 'prebuilds');
  const onnxPrebuilds = path.join(nm, 'onnxruntime-node', 'bin', 'napi-v6');

  for (const prefix of ['rasterwave-node-', 'rubato-fft-node-']) {
    const keep = platform === 'darwin'
      ? `${prefix}darwin-${arch}`
      : platform === 'linux'
        ? `${prefix}linux-${arch}-gnu`
        : `${prefix}win32-${arch}-msvc`;
    try {
      for (const entry of fs.readdirSync(nm)) {
        if (entry.startsWith(prefix) && entry !== keep) {
          rmrf(path.join(nm, entry));
        }
      }
    } catch { /* ignore */ }
  }

  // Prune EVERY package's prebuilds/ directory (wsjtx-lib, hamlib, bcrypt,
  // @serialport/bindings-cpp, etc.) to the exact target platform/arch. On Linux
  // (glibc desktop targets), also strip *.musl.node binaries because linuxdeploy
  // runs ldd on every ELF inside the AppDir and exits non-zero on musl ELFs.
  for (const prebuildsDir of findPrebuildsDirs(nm)) {
    let entries;
    try { entries = fs.readdirSync(prebuildsDir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const entryPath = path.join(prebuildsDir, entry.name);
      if (!entry.isDirectory()) continue;
      if (!isMatchingPrebuildDir(entry.name, platform, arch)) {
        rmrf(entryPath);
        continue;
      }
      if (platform === 'linux') {
        let files;
        try { files = fs.readdirSync(entryPath); } catch { continue; }
        for (const file of files) {
          if (/\.musl\.node$/i.test(file)) {
            rmrf(path.join(entryPath, file));
          }
        }
      }
    }
  }

  if (platform === 'linux') {
    const keepWsjtxArch = arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
    rmrf(path.join(wsjtxPrebuilds, keepWsjtxArch, 'libstdc++.so.6'));
  }

  const onnxKeepArch = arch === 'arm64' ? 'arm64' : 'x64';
  if (fs.existsSync(onnxPrebuilds)) {
    for (const osEntry of fs.readdirSync(onnxPrebuilds)) {
      const osDir = path.join(onnxPrebuilds, osEntry);
      if (osEntry !== platform) {
        rmrf(osDir);
        continue;
      }
      for (const archEntry of fs.readdirSync(osDir)) {
        if (archEntry !== onnxKeepArch) {
          rmrf(path.join(osDir, archEntry));
        }
      }
    }
    if (platform === 'linux') {
      // Remove optional NVIDIA CUDA/TensorRT provider libraries downloaded by
      // onnxruntime-node postinstall on Linux x64. They link against host CUDA
      // libraries (e.g. libcublas.so.13) that cannot be bundled by linuxdeploy
      // and are unnecessary for CPU DeepCW execution inside Desktop App bundles.
      const keptLinuxOnnxDir = path.join(onnxPrebuilds, 'linux', onnxKeepArch);
      if (fs.existsSync(keptLinuxOnnxDir)) {
        for (const file of fs.readdirSync(keptLinuxOnnxDir)) {
          if (/^libonnxruntime_providers_(cuda|tensorrt|shared)\.so/i.test(file)) {
            rmrf(path.join(keptLinuxOnnxDir, file));
          }
        }
      }
    }
  }
}

function assertPackagedImageRadioRuntime(nm, platform, arch) {
  const rasterwaveKeep = platform === 'darwin'
    ? `rasterwave-node-darwin-${arch}`
    : platform === 'linux'
      ? `rasterwave-node-linux-${arch}-gnu`
      : `rasterwave-node-win32-${arch}-msvc`;
  for (const pkg of ['pngjs', 'rasterwave-node', rasterwaveKeep]) {
    if (!fs.existsSync(path.join(nm, pkg))) {
      throw new Error(`Missing packaged Image Radio dependency: ${pkg}`);
    }
  }
  const bindingDir = path.join(nm, rasterwaveKeep);
  if (!fs.readdirSync(bindingDir).some((entry) => entry.endsWith('.node'))) {
    throw new Error(`Missing packaged rasterwave native binding: ${rasterwaveKeep}`);
  }
  console.log(`Image Radio runtime verified: pngjs, rasterwave-node, ${rasterwaveKeep}`);
}

function patchMacosWsjtxInstallNames(appRoot, arch) {
  const prebuiltDir = path.join(appRoot, 'node_modules', 'wsjtx-lib', 'prebuilds', `darwin-${arch}`);
  if (!fs.existsSync(prebuiltDir)) return;
  console.log(`Patching macOS wsjtx-lib dylib install names in ${prebuiltDir}...`);
  const homebrewPrefix = fs.existsSync('/opt/homebrew') ? '/opt/homebrew' : '/usr/local';
  const runQuiet = (cmd) => {
    try { execSync(cmd, { cwd: prebuiltDir, stdio: 'pipe' }); } catch { /* ignore */ }
  };
  runQuiet('install_name_tool -id @loader_path/libfftw3f.3.dylib libfftw3f.3.dylib');
  runQuiet('install_name_tool -id @loader_path/libfftw3f_threads.3.dylib libfftw3f_threads.3.dylib');
  runQuiet('install_name_tool -id @loader_path/libgfortran.5.dylib libgfortran.5.dylib');
  if (fs.existsSync(path.join(prebuiltDir, 'libquadmath.0.dylib'))) {
    runQuiet('install_name_tool -id @loader_path/libquadmath.0.dylib libquadmath.0.dylib');
  }
  if (fs.existsSync(path.join(prebuiltDir, 'libgcc_s.1.1.dylib'))) {
    runQuiet('install_name_tool -id @loader_path/libgcc_s.1.1.dylib libgcc_s.1.1.dylib');
  }
  runQuiet(`install_name_tool -change ${homebrewPrefix}/opt/fftw/lib/libfftw3f.3.dylib @loader_path/libfftw3f.3.dylib wsjtx_lib_nodejs.node`);
  runQuiet(`install_name_tool -change ${homebrewPrefix}/opt/fftw/lib/libfftw3f_threads.3.dylib @loader_path/libfftw3f_threads.3.dylib wsjtx_lib_nodejs.node`);
  runQuiet(`install_name_tool -change ${homebrewPrefix}/opt/gcc@14/lib/gcc/14/libgfortran.5.dylib @loader_path/libgfortran.5.dylib wsjtx_lib_nodejs.node`);
  runQuiet(`install_name_tool -change ${homebrewPrefix}/opt/gcc@14/lib/gcc/14/libquadmath.0.dylib @loader_path/libquadmath.0.dylib wsjtx_lib_nodejs.node`);
  runQuiet(`install_name_tool -change ${homebrewPrefix}/opt/fftw/lib/libfftw3f.3.dylib @loader_path/libfftw3f.3.dylib libfftw3f_threads.3.dylib`);
  runQuiet('install_name_tool -change @rpath/libquadmath.0.dylib @loader_path/libquadmath.0.dylib libgfortran.5.dylib');
  runQuiet('install_name_tool -change @rpath/libgcc_s.1.1.dylib @loader_path/libgcc_s.1.1.dylib libgfortran.5.dylib');
}

function fixMacosRuntimeRpaths(appRoot) {
  console.log('Fixing macOS duplicate LC_RPATH entries...');
  const runtimeFiles = [
    ...findFilesByExt(path.join(appRoot, 'node_modules'), '.node'),
    ...findFilesByExt(path.join(appRoot, 'node_modules'), '.dylib'),
  ];
  let fixedCount = 0;
  for (const runtimeFile of runtimeFiles) {
    try {
      const output = execSync(`otool -l ${shellQuote(runtimeFile)}`, { encoding: 'utf8' });
      const rpaths = Array.from(output.matchAll(/^\s*path\s+(.+?)\s+\(offset\s+\d+\)$/gm), (m) => m[1]);
      const seen = new Set();
      const duplicates = [];
      for (const rp of rpaths) {
        if (seen.has(rp) && !duplicates.includes(rp)) duplicates.push(rp);
        seen.add(rp);
      }
      if (duplicates.length > 0) {
        for (const rp of duplicates) {
          const count = rpaths.filter((p) => p === rp).length;
          for (let i = 1; i < count; i += 1) {
            execSync(`install_name_tool -delete_rpath ${shellQuote(rp)} ${shellQuote(runtimeFile)}`, { stdio: 'pipe' });
          }
        }
        execSync(`codesign -f -s - ${shellQuote(runtimeFile)}`, { stdio: 'pipe' });
        fixedCount += 1;
      }
    } catch { /* ignore */ }
  }
  console.log(`macOS RPATH fix complete (${fixedCount}/${runtimeFiles.length})`);
}

function signMacosStagedBinaries(appRoot, stageRoot, arch) {
  if (process.platform !== 'darwin') return;
  const identity = process.env.TX5DR_CODESIGN_IDENTITY_FULL || process.env.APPLE_IDENTITY || '-';
  const entitlementsPath = path.join(PROJECT_ROOT, 'build', 'entitlements.mac.plist');
  const runtimeFiles = [
    ...findFilesByExt(path.join(appRoot, 'node_modules'), '.dylib'),
    ...findFilesByExt(path.join(appRoot, 'node_modules'), '.node'),
  ];
  const nodeBin = path.join(stageRoot, 'bin', `darwin-${arch}`, 'node');
  if (fs.existsSync(nodeBin)) runtimeFiles.push(nodeBin);

  const hardened = identity !== '-';
  console.log(`Signing ${runtimeFiles.length} macOS runtime binaries (identity=${hardened ? identity : 'ad-hoc'})...`);
  for (const file of runtimeFiles) {
    const args = ['codesign', '--force', '--sign', shellQuote(identity)];
    if (hardened) {
      args.push('--options runtime', '--entitlements', shellQuote(entitlementsPath), '--timestamp');
    }
    args.push(shellQuote(file));
    execSync(args.join(' '), { stdio: 'pipe' });
  }
}

function stageExtraResources(stageRoot, platform, arch) {
  const triplet = `${platform}-${arch}`;
  const srcBinDir = path.join(PROJECT_ROOT, 'resources', 'bin', triplet);
  const nodeExe = platform === 'win32' ? 'node.exe' : 'node';
  if (!fs.existsSync(path.join(srcBinDir, nodeExe))) {
    throw new Error(`Missing portable Node binary: ${path.join(srcBinDir, nodeExe)}`);
  }

  fs.cpSync(srcBinDir, path.join(stageRoot, 'bin', triplet), { recursive: true });
  fs.cpSync(path.join(PROJECT_ROOT, 'resources', 'models'), path.join(stageRoot, 'models'), { recursive: true });
  fs.cpSync(path.join(PROJECT_ROOT, 'resources', 'licenses'), path.join(stageRoot, 'licenses'), { recursive: true });
  fs.copyFileSync(path.join(PROJECT_ROOT, 'resources', 'README.txt'), path.join(stageRoot, 'README.txt'));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const platform = args.platform || process.platform;
  const arch = args.arch || process.arch;

  console.log(`Preparing Tauri app resources for ${platform}-${arch} (bundled + allowlist mode)...`);
  rmrf(STAGE_ROOT);
  // Tauri copies staged resources into target/<profile>/ without deleting
  // removed files across incremental builds or cached target directories.
  const tauriTargetRoot = path.join(PROJECT_ROOT, 'packages', 'tauri-app', 'src-tauri', 'target');
  for (const profile of ['release', 'debug']) {
    for (const entry of ['app', 'bin', 'models', 'licenses', 'README.txt']) {
      rmrf(path.join(tauriTargetRoot, profile, entry));
    }
    rmrf(path.join(tauriTargetRoot, profile, 'bundle', 'appimage', 'TX-5DR.AppDir'));
    rmrf(path.join(tauriTargetRoot, profile, 'bundle', 'appimage_deb'));
  }
  const appRoot = path.join(STAGE_ROOT, 'app');
  fs.mkdirSync(appRoot, { recursive: true });

  const externalsInfo = await resolveRuntimeExternals(platform, arch);
  const { metafiles, serverWorkers } = await bundleRuntimeWorkspaces(appRoot, externalsInfo.externalNpmNames);
  copyAllowlistedNodeModules(appRoot, externalsInfo, platform, arch);
  stageExtraResources(STAGE_ROOT, platform, arch);

  if (platform === 'darwin') {
    patchMacosWsjtxInstallNames(appRoot, arch);
    fixMacosRuntimeRpaths(appRoot);
    signMacosStagedBinaries(appRoot, STAGE_ROOT, arch);
  }

  // Fail fast if any bundled import/require cannot resolve strictly inside appRoot/node_modules
  const audit = await auditPackagedApp(appRoot, {
    metafiles,
    expectedServerWorkers: serverWorkers,
  });

  const stageStats = collectDirectoryStats(STAGE_ROOT);
  const nmStats = collectDirectoryStats(path.join(appRoot, 'node_modules'));
  console.log(
    `Dependency audit passed (${audit.checkedFiles} JS files, ${audit.checkedSpecifiers} specifiers, `
    + `${audit.verifiedWorkers.length} workers: ${audit.verifiedWorkers.join(', ')}).`,
  );
  console.log(
    `Staged Tauri resources successfully at ${STAGE_ROOT}: `
    + `${stageStats.files} total files (${(stageStats.bytes / 1024 / 1024).toFixed(2)} MiB), `
    + `node_modules=${nmStats.files} files (${(nmStats.bytes / 1024 / 1024).toFixed(2)} MiB).`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
