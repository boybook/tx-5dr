import assert from 'node:assert/strict';
import test from 'node:test';

import {
  compareVersions,
  highestRequired,
  isElfHeader,
  parseRequiredVersions,
} from '../check-linux-glibc.mjs';

// Trimmed `readelf -V --wide` output of a Tauri binary linked on glibc 2.39.
const READELF_WEAK_239 = `
Version symbols section '.gnu.version' contains 300 entries:
 Addr: 0x0000000000001234  Offset: 0x001234  Link: 6 (.dynsym)
  000:   0 (*local*)       2 (GLIBC_2.34)    0 (*local*)       0 (*local*)
  108:   3 (GLIBC_2.2.5)   3 (GLIBC_2.2.5)  14 (GLIBC_2.39)    3 (GLIBC_2.2.5)

Version needs section '.gnu.version_r' contains 2 entries:
 Addr: 0x0000000000001400  Offset: 0x001400  Link: 7 (.dynstr)
  000000: Version: 1  File: libc.so.6  Cnt: 4
  0x01b0:   Name: GLIBC_2.2.5  Flags: none  Version: 3
  0x01d0:   Name: GLIBC_2.34  Flags: none  Version: 2
  0x01e0:   Name: GLIBC_2.39  Flags: WEAK  Version: 20
  0x0010: Version: 1  File: libstdc++.so.6  Cnt: 1
  0x0200:   Name: GLIBCXX_3.4.29  Flags: none  Version: 5
`;

test('compareVersions orders dotted versions numerically', () => {
  assert.equal(compareVersions('2.36', '2.39'), -1);
  assert.equal(compareVersions('3.4.30', '3.4.4'), 1);
  assert.equal(compareVersions('2.36', '2.36.0'), 0);
});

test('isElfHeader recognises the ELF magic only', () => {
  assert.equal(isElfHeader(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), true);
  assert.equal(isElfHeader(Buffer.from('#!/b')), false);
  assert.equal(isElfHeader(Buffer.from([0x7f, 0x45])), false);
});

test('a version the linker marked WEAK is not a requirement', () => {
  const required = parseRequiredVersions(READELF_WEAK_239);
  assert.deepEqual(required, ['GLIBC_2.2.5', 'GLIBC_2.34', 'GLIBCXX_3.4.29']);
  assert.deepEqual(highestRequired(required), { glibc: '2.34', glibcxx: '3.4.29' });
});

test('the same version without WEAK is a requirement', () => {
  const required = parseRequiredVersions(READELF_WEAK_239.replace('Flags: WEAK', 'Flags: none'));
  assert.equal(highestRequired(required).glibc, '2.39');
});

test('version definitions of a library are not requirements', () => {
  const definitions = `
Version definition section '.gnu.version_d' contains 2 entries:
  000000: Rev: 1  Flags: BASE  Index: 1  Cnt: 1  Name: libstdc++.so.6
  0x001c: Rev: 1  Flags: none  Index: 2  Cnt: 1  Name: GLIBCXX_3.4.30
`;
  assert.deepEqual(parseRequiredVersions(definitions), []);
  assert.deepEqual(highestRequired([]), { glibc: null, glibcxx: null });
});
