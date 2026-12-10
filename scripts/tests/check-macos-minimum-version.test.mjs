import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVersions,
  declaredMinimumSystemVersion,
  isMachOHeader,
  parseDependencies,
  parseMinimumVersions,
} from '../check-macos-minimum-version.mjs';

test('compareVersions orders dotted versions numerically', () => {
  assert.equal(compareVersions('14.0', '14.0'), 0);
  assert.equal(compareVersions('14', '14.0.0'), 0);
  assert.equal(compareVersions('26.0', '14.0'), 1);
  assert.equal(compareVersions('11.0', '14.0'), -1);
  assert.equal(compareVersions('13.5', '13.10'), -1);
});

test('declared minimum comes from tauri.conf.json', () => {
  assert.match(declaredMinimumSystemVersion(), /^\d+\.\d+/);
});

test('isMachOHeader accepts thin and fat Mach-O, rejects Java classes and text', () => {
  const be = (a, b) => { const buf = Buffer.alloc(8); buf.writeUInt32BE(a, 0); buf.writeUInt32BE(b, 4); return buf; };
  assert.equal(isMachOHeader(be(0xcffaedfe, 0x0c000001)), true); // arm64, little-endian on disk
  assert.equal(isMachOHeader(be(0xcafebabe, 2)), true); // universal, two archs
  assert.equal(isMachOHeader(be(0xcafebabe, 52)), false); // Java class, version 52
  assert.equal(isMachOHeader(Buffer.from('#!/bin/sh\n')), false);
  assert.equal(isMachOHeader(Buffer.from('ab')), false);
});

test('parseMinimumVersions reads LC_BUILD_VERSION and LC_VERSION_MIN_MACOSX for every arch', () => {
  const otool = `
lib.dylib (architecture x86_64):
Load command 9
      cmd LC_VERSION_MIN_MACOSX
  cmdsize 16
  version 10.13
      sdk 11.0
lib.dylib (architecture arm64):
Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos 26.0
      sdk 26.0
`;
  assert.deepEqual(parseMinimumVersions(otool), ['10.13', '26.0']);
});

test('parseDependencies lists linked libraries without headers', () => {
  const otool = `libwsjtx_core.dylib:
\t@rpath/libwsjtx_core.dylib (compatibility version 0.0.0, current version 0.0.0)
\t/opt/homebrew/opt/fftw/lib/libfftw3f.3.dylib (compatibility version 10.0.0, current version 10.10.0)
\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1359.40.3)
`;
  assert.deepEqual(parseDependencies(otool), [
    '@rpath/libwsjtx_core.dylib',
    '/opt/homebrew/opt/fftw/lib/libfftw3f.3.dylib',
    '/usr/lib/libSystem.B.dylib',
  ]);
});
