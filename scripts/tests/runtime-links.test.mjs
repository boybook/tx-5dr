import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRuntimeTree, assertNoRuntimeLinks } from '../stage-runtime-app.mjs';

test('native library aliases survive removal of the build tree', { skip: process.platform === 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-links-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, 'src');
  const lib = path.join(src, 'build', 'Release');
  const dst = path.join(root, 'app');
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(path.join(lib, 'lib.so.8.0'), 'native');
  fs.symlinkSync('lib.so.8.0', path.join(lib, 'lib.so.8'));
  fs.symlinkSync(path.join(lib, 'lib.so.8'), path.join(lib, 'lib.so'));
  assert.throws(() => assertNoRuntimeLinks(src), /Unexpected runtime symlink/);
  copyRuntimeTree(src, dst);
  fs.rmSync(src, { recursive: true });
  assertNoRuntimeLinks(dst);
  assert.equal(fs.readFileSync(path.join(dst, 'build/Release/lib.so'), 'utf8'), 'native');
});
