import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const conf = JSON.parse(readFileSync(new URL('../../packages/tauri-app/src-tauri/tauri.conf.json', import.meta.url), 'utf8'));

// The Electron desktop app (<= 1.0.2) shipped deb and rpm packages named
// `tx-5dr`. Tauri derives the deb name `tx-5dr` from productName, so the deb
// upgrades it in place, but names the rpm `TX-5DR`; without Obsoletes an rpm
// upgrade would leave both apps installed side by side.
test('the desktop rpm replaces the Electron tx-5dr package', () => {
  assert.equal(conf.productName, 'TX-5DR');
  assert.ok(conf.bundle?.linux?.rpm?.obsoletes?.includes('tx-5dr'));
});
