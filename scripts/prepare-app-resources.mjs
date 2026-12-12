#!/usr/bin/env node

/**
 * Tauri Desktop App resources: the shared runtime app staged by
 * `scripts/stage-runtime-app.mjs --artifact tauri` at
 * packages/tauri-app/src-tauri/staged-resources/app (models, licenses and
 * README.txt beside it), plus the desktop-only layer: the portable Node binary
 * and, on macOS, LC_RPATH cleanup and code signing.
 *
 * Usage: node scripts/prepare-app-resources.mjs [--platform <p>] [--arch <a>]
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectDirectoryStats } from './app-packaging-audit.mjs';
import {
  findFilesByExt,
  formatStats,
  parseArgs,
  rmrf,
  shellQuote,
  stageRuntimeApp,
} from './stage-runtime-app.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGE_ROOT = path.join(PROJECT_ROOT, 'packages', 'tauri-app', 'src-tauri', 'staged-resources');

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

function stagePortableNode(stageRoot, platform, arch) {
  const triplet = `${platform}-${arch}`;
  const srcBinDir = path.join(PROJECT_ROOT, 'resources', 'bin', triplet);
  const nodeExe = platform === 'win32' ? 'node.exe' : 'node';
  if (!fs.existsSync(path.join(srcBinDir, nodeExe))) {
    throw new Error(`Missing portable Node binary: ${path.join(srcBinDir, nodeExe)}`);
  }
  fs.cpSync(srcBinDir, path.join(stageRoot, 'bin', triplet), { recursive: true });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const platform = args.platform || process.platform;
  const arch = args.arch || process.arch;

  console.log(`Preparing Tauri app resources for ${platform}-${arch}...`);
  rmrf(STAGE_ROOT);
  // Tauri copies staged resources into target/<profile>/ without deleting
  // removed files across incremental builds or cached target directories.
  const tauriTargetRoot = path.join(PROJECT_ROOT, 'packages', 'tauri-app', 'src-tauri', 'target');
  for (const buildProfile of ['release', 'debug']) {
    for (const entry of ['app', 'bin', 'models', 'licenses', 'README.txt']) {
      rmrf(path.join(tauriTargetRoot, buildProfile, entry));
    }
    rmrf(path.join(tauriTargetRoot, buildProfile, 'bundle', 'appimage', 'TX-5DR.AppDir'));
    rmrf(path.join(tauriTargetRoot, buildProfile, 'bundle', 'appimage_deb'));
  }

  const appRoot = path.join(STAGE_ROOT, 'app');
  await stageRuntimeApp({ artifact: 'tauri', appRoot, platform, arch });
  stagePortableNode(STAGE_ROOT, platform, arch);

  if (platform === 'darwin') {
    fixMacosRuntimeRpaths(appRoot);
    signMacosStagedBinaries(appRoot, STAGE_ROOT, arch);
  }

  console.log(
    `Staged Tauri resources successfully at ${STAGE_ROOT}: `
    + `${formatStats(collectDirectoryStats(STAGE_ROOT))} total, `
    + `node_modules=${formatStats(collectDirectoryStats(path.join(appRoot, 'node_modules')))}.`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
