import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { readReleaseResource, uploadOss } from './release-http.mjs';

export function validateTransfer({ version, assets }) {
  if (!/^\d+\.\d+\.\d+-nightly\.\d{12}\+g[0-9a-f]{7}$/.test(version) || !Array.isArray(assets) || !assets.length)
    throw new Error('Invalid nightly transfer');
  const names = new Set();
  for (const { product, name, id, hash, size } of assets) {
    if (!['app', 'server', 'android-runtime'].includes(product) ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_.+-]*$/.test(name) || names.has(name) ||
        !/^[a-f0-9]{64}$/.test(hash) || !/^[1-9]\d+$/.test(id) || !Number.isSafeInteger(size) || size <= 0)
      throw new Error('Invalid release asset');
    names.add(name);
  }
}

export async function distribute({ version, assets }, base, bucket, config, localFile) {

  for (const asset of assets) {
    const { product, name, hash } = asset;
    const object = `tx-5dr/${product}/builds/${version}/${name}`;
    const url = base + '/' + object.split('/').map(encodeURIComponent).join('/');
    const remote = await readReleaseResource(url);
    if (remote.status === 200) {
      if (remote.sha256 !== hash) throw new Error('Immutable OSS conflict: ' + object);
      continue;
    }
    if (remote.status !== 404) throw new Error('OSS preflight HTTP ' + remote.status);
    await uploadOss(['cp', await localFile(asset), 'oss://' + bucket + '/' + object, '-c', config]);
    const verify = await readReleaseResource(url);
    if (verify.status !== 200 || verify.sha256 !== hash) throw new Error('CDN verification failed: ' + object);
  }
}

export async function verifiedAsset({ hash, size }, file) {
  const digest = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    if (bytes > size) throw new Error('Oversized draft asset');
    digest.update(chunk);
  }
  if (bytes !== size || digest.digest('hex') !== hash) throw new Error('Draft integrity mismatch');
  return file;
}

export async function runPublisher(env) {
  const plan = JSON.parse(env.TRANSFER);
  validateTransfer(plan);
  const dir = await mkdtemp(tmpdir() + '/tx5dr-');
  try {
    const config = dir + '/oss.conf';
    const region = /oss-([a-z0-9-]+)\.aliyuncs\.com/.exec(env.OSS_ENDPOINT)?.[1];
    if (!region || !env.OSS_ACCESS_KEY_ID || !env.OSS_ACCESS_KEY_SECRET || !env.OSS_BUCKET || !env.OSS_BASE_URL)
      throw new Error('Missing publisher configuration');
    await writeFile(config, `[Credentials]\nlanguage=EN\nregion=${region}\nendpoint=${env.OSS_ENDPOINT}\naccessKeyID=${env.OSS_ACCESS_KEY_ID}\naccessKeySecret=${env.OSS_ACCESS_KEY_SECRET}\n`, { mode: 0o600 });
    await distribute(plan, env.OSS_BASE_URL.replace(/\/+$/, ''), env.OSS_BUCKET, config, asset => verifiedAsset(asset, '/draft/' + asset.id));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
