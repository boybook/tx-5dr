#!/usr/bin/env node

import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_PACKAGE_PATH = path.join(PROJECT_ROOT, 'package.json');
const SUPERVISOR_PACKAGE_PATH = path.join(PROJECT_ROOT, 'packages', 'desktop-supervisor', 'package.json');
const TAURI_PACKAGE_PATH = path.join(PROJECT_ROOT, 'packages', 'tauri-app', 'package.json');
const TAURI_CONF_PATH = path.join(PROJECT_ROOT, 'packages', 'tauri-app', 'src-tauri', 'tauri.conf.json');
const CARGO_TOML_PATH = path.join(PROJECT_ROOT, 'packages', 'tauri-app', 'src-tauri', 'Cargo.toml');
const BUILD_INFO_PATH = path.join(PROJECT_ROOT, 'packages', 'server', 'src', 'generated', 'buildInfo.json');
const SERVER_BUILD_INFO_SCRIPT = path.join(PROJECT_ROOT, 'scripts', 'prepare-server-build-info.mjs');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = 'true';
      continue;
    }
    args[key] = next;
    i += 1;
  }
  return args;
}

function requireArg(args, key) {
  const value = args[key];
  if (!value) {
    throw new Error(`Missing required argument: --${key}`);
  }
  return value;
}

async function updateJsonVersion(filePath, version) {
  const raw = await fs.readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  parsed.version = version;
  await fs.writeFile(filePath, `${JSON.stringify(parsed, null, 2)}\n`);
}

async function updateCargoVersion(filePath, version) {
  const raw = await fs.readFile(filePath, 'utf8');
  const updated = raw.replace(/^version\s*=\s*"[^"]*"/m, `version = "${version}"`);
  await fs.writeFile(filePath, updated);
}

/**
 * Tauri / Cargo / macOS CFBundleShortVersionString require valid SemVer without
 * illegal characters; strip build metadata (`+g...`) for Cargo/bundle version
 * while keeping the exact canonical version in buildInfo.json and package.json.
 */
function normalizeBundleSemver(version) {
  return String(version).replace(/\+.*$/, '');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const channel = requireArg(args, 'channel');
  if (channel !== 'release' && channel !== 'nightly') {
    throw new Error(`Unsupported channel: ${channel}`);
  }

  const commit = requireArg(args, 'commit');
  const buildTimestamp = requireArg(args, 'build-timestamp');
  const buildStamp = requireArg(args, 'build-stamp');
  const inputVersion = args['version'] || '';

  const serverBuildInfoArgs = [
    SERVER_BUILD_INFO_SCRIPT,
    '--channel', channel,
    '--commit', commit,
    '--build-timestamp', buildTimestamp,
    '--build-stamp', buildStamp,
    '--distribution', 'app',
  ];
  if (channel === 'release') {
    serverBuildInfoArgs.push('--version', inputVersion);
  }
  execFileSync(process.execPath, serverBuildInfoArgs, { cwd: PROJECT_ROOT, stdio: 'inherit' });

  const buildInfo = JSON.parse(await fs.readFile(BUILD_INFO_PATH, 'utf8'));
  const bundleVersion = normalizeBundleSemver(buildInfo.version);

  await updateJsonVersion(ROOT_PACKAGE_PATH, buildInfo.version);
  await updateJsonVersion(SUPERVISOR_PACKAGE_PATH, buildInfo.version);
  await updateJsonVersion(TAURI_PACKAGE_PATH, buildInfo.version);

  const tauriConfRaw = await fs.readFile(TAURI_CONF_PATH, 'utf8');
  const tauriConf = JSON.parse(tauriConfRaw);
  tauriConf.version = bundleVersion;
  const updaterPubkey = args['updater-pubkey'] || process.env.TAURI_UPDATER_PUBKEY || '';
  if (updaterPubkey) {
    tauriConf.plugins = tauriConf.plugins || {};
    tauriConf.plugins.updater = tauriConf.plugins.updater || {};
    tauriConf.plugins.updater.pubkey = updaterPubkey;
  }
  if (process.env.TAURI_SIGNING_PRIVATE_KEY) {
    tauriConf.bundle = tauriConf.bundle || {};
    tauriConf.bundle.createUpdaterArtifacts = true;
  }
  await fs.writeFile(TAURI_CONF_PATH, `${JSON.stringify(tauriConf, null, 2)}\n`);

  await updateCargoVersion(CARGO_TOML_PATH, bundleVersion);

  process.stdout.write(`${JSON.stringify(buildInfo, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
