import assert from 'node:assert/strict';
import test from 'node:test';
import { assertPluginMarketIndexAvailable } from '../plugin-market-gate.mjs';

const entry = (version, minPluginApiVersion) => ({
  version, minPluginApiVersion, artifactManifestVersion: 1, size: 10,
  artifactUrl: `https://example.org/${version}.zip`, sha256: 'a'.repeat(64),
});
const old = entry('1.0.0', '2.6.0');
const current = entry('1.1.0', '3.1.0');
const index = (...plugins) => ({ schemaVersion: 3, plugins });
const check = (value, zip = { status: 200, sha256: current.sha256 }) =>
  assertPluginMarketIndexAvailable('3.1.0', 'index', async url => url === 'index' ? { status: 200, value } : zip);

test('selects the newest compatible non-yanked version for each SDK major', async () => {
  const value = index(
    { name: 'a', versions: [old, entry('1.2.0', '3.2.0'), current, { ...entry('1.3.0', '3.1.0'), yanked: true }] },
    { name: 'future', versions: [entry('1.0.0', '4.0.0')] },
    { name: 'withdrawn', versions: [{ ...old, yanked: true }] },
  );
  for (const [sdk, expected] of [['2.9.0', old], ['3.1.0', current]]) {
    const urls = [];
    const count = await assertPluginMarketIndexAvailable(sdk, 'index', async (url, format) => {
      if (format === 'json') return { status: 200, value };
      urls.push(url);
      return { status: 200, sha256: expected.sha256 };
    });
    assert.deepEqual(urls, [expected.artifactUrl]);
    assert.equal(count, 1);
  }
});

test('rejects legacy-only and partially migrated markets before any upload', async () => {
  const legacy = { name: 'legacy', versions: [old] };
  await assert.rejects(check(index(legacy)), /legacy/);
  await assert.rejects(check(index({ name: 'ok', versions: [current] }, legacy)), /legacy/);
  await assert.rejects(check(index({ name: 'future', versions: [entry('2.0.0', '3.2.0')] })), /empty catalog/);
});

test('rejects missing and mismatched selected archives', async () => {
  const value = index({ name: 'a', versions: [current] });
  await assert.rejects(check(value, { status: 404 }), /archive unavailable/);
  await assert.rejects(check(value, { status: 200, sha256: 'b'.repeat(64) }), /checksum mismatch/);
});

test('rejects a missing, legacy, malformed or empty marketplace index', async () => {
  await assert.rejects(assertPluginMarketIndexAvailable('3.1.0', 'u', async () => ({ status: 404 })), /HTTP 404/);
  await assert.rejects(check({ schemaVersion: 2, plugins: [{}] }), /schema v3/);
  await assert.rejects(check(index({ name: 'a' })), /Invalid/);
  for (const invalid of [{ version: 'broken' }, { minPluginApiVersion: undefined }, { yanked: 'false' }]) {
    await assert.rejects(check(index({ name: 'a', versions: [current, { ...old, ...invalid }] })), /Invalid/);
  }
  await assert.rejects(check(index()), /schema v3/);
});
