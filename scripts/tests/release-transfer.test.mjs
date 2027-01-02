import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { validateTransfer, distribute, verifiedAsset } from '../release-transfer.mjs';

const asset = { id: '1234', product: 'app', name: 'TX-5DR+g1234567.dmg', size: 3,
  hash: createHash('sha256').update('abc').digest('hex') };
const plan = { version: '1.1.1-nightly.202701010000+g1234567', assets: [asset] };

test('isolated worker accepts only versioned nightly destinations', () => {
  validateTransfer(plan);
  for (const patch of [{ name: '../latest.json' }, { product: 'docker' }, { id: 'https://example.com' }, { size: -1 }, { hash: '' }])
    assert.throws(() => validateTransfer({ ...plan, assets: [{ ...asset, ...patch }] }));
  assert.throws(() => validateTransfer({ ...plan, assets: [asset, asset] }));
  assert.throws(() => validateTransfer({ ...plan, version: '1.1.1' }));
});

test('resuming checks immutable objects before downloading', async t => {
  const run = () => distribute(plan, 'https://cdn.invalid', 'bucket', '', () => assert.fail());
  const fetch = t.mock.method(globalThis, 'fetch', () => new Response('abc'));
  await run();
  assert.match(fetch.mock.calls[0].arguments[0], /%2Bg1234567/);
  fetch.mock.mockImplementation(() => new Response('xyz'));
  await assert.rejects(run, /Immutable OSS conflict/);
  fetch.mock.mockImplementation(() => new Response('', { status: 403 }));
  await assert.rejects(run, /403/);
});

test('streamed draft assets require exact length and SHA256', async t => {
  const dir = await mkdtemp(tmpdir() + '/transfer-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = dir + '/asset';
  await writeFile(file, 'abc');
  assert.equal(await verifiedAsset(asset, file), file);
  for (const body of ['axx', 'a', 'abcd']) {
    await writeFile(file, body);
    await assert.rejects(verifiedAsset(asset, file), /integrity|Oversized/);
  }
});
