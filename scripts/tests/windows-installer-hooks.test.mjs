import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The Windows NSIS hooks hard-code names that must stay in step with the app
// identity, or the Electron and early-1.0.3 migrations silently stop matching.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TAURI_DIR = path.join(ROOT, 'packages', 'tauri-app', 'src-tauri');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');

const hooks = read(TAURI_DIR, 'hooks.nsh');
const tauriConf = JSON.parse(read(TAURI_DIR, 'tauri.conf.json'));

function hookDefine(name) {
  const match = hooks.match(new RegExp(`^!define ${name} "([^"]*)"`, 'm'));
  assert.ok(match, `hooks.nsh must define ${name}`);
  return match[1];
}

// UUID v5 as electron-builder computes its registry GUID from the appId.
function electronBuilderGuid(appId) {
  const namespace = Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex');
  const hash = crypto.createHash('sha1').update(namespace).update(appId).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

test('installer hooks are wired into the per-user NSIS bundle', () => {
  const nsis = tauriConf.bundle.windows.nsis;
  assert.equal(nsis.installMode, 'currentUser');
  assert.equal(nsis.installerHooks, './hooks.nsh');
});

test('Electron registry GUID matches the appId shared with the Electron build', () => {
  assert.equal(tauriConf.identifier, 'com.tx5dr.app');
  assert.equal(hookDefine('TX5DR_ELECTRON_GUID'), electronBuilderGuid(tauriConf.identifier));
  assert.equal(hookDefine('TX5DR_ELECTRON_GUID'), '8b403c64-d41e-57eb-86ac-40e682405c1c');
});

test('folder and binary names match the product, data paths and Cargo package', () => {
  const dirName = hookDefine('TX5DR_DIR_NAME');
  assert.equal(dirName, tauriConf.productName);
  const appPaths = read(ROOT, 'packages', 'desktop-supervisor', 'src', 'appPaths.ts');
  assert.match(appPaths, new RegExp(`APP_DIR_NAME = '${dirName}'`));

  const cargoName = read(TAURI_DIR, 'Cargo.toml').match(/^\[package\][\s\S]*?^name = "([^"]+)"/m)?.[1];
  assert.equal(hookDefine('TX5DR_TAURI_EXE'), `${cargoName}.exe`);
  assert.equal(hookDefine('TX5DR_PROGRAMS_SUBDIR'), 'Programs\\${TX5DR_DIR_NAME}');
});
