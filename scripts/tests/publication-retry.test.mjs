import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REQUIRED_RELEASE_JOBS, verifyPublicationRetry } from '../verify-publication-retry.mjs';

const run = { path: '.github/workflows/release.yml', repository: { full_name: 'boybook/tx-5dr' }, event: 'push', status: 'completed', head_branch: 'v1.0.0', head_sha: 'a'.repeat(40) };
const names = ['verify', 'docker / build', 'android / Build Android Runtime (Linux arm64)', ...['arm64','amd64'].map(arch=>`server / Build Server Package (Linux ${arch})`),
  'app / build (windows-2022, win32, x64, tx-5dr-windows-x64)', 'app / build (macos-latest, darwin, arm64, tx-5dr-macos-arm64)', 'app / build (macos-15-intel, darwin, x64, tx-5dr-macos-x64)', 'app / build (ubuntu-22.04, linux, x64, tx-5dr-linux-x64)', 'app / build (ubuntu-22.04-arm, linux, arm64, tx-5dr-linux-arm64)'];
const jobs=names.map(name=>({name,conclusion:'success'}));
test('allows failed publication only when every original product gate passed',()=>{
  assert.deepEqual(verifyPublicationRetry(run,[...jobs,{name:'publish',conclusion:'failure'}],'boybook/tx-5dr'),{sha:run.head_sha,tag:'v1.0.0'});
  assert.throws(()=>verifyPublicationRetry(run,jobs.slice(1),'boybook/tx-5dr'));
  assert.throws(()=>verifyPublicationRetry(run,jobs.map((j,i)=>i?j:{...j,conclusion:'failure'}),'boybook/tx-5dr'));
  assert.throws(()=>verifyPublicationRetry({...run,event:'pull_request'},jobs,'boybook/tx-5dr'));
  assert.throws(()=>verifyPublicationRetry({...run,head_branch:'main'},jobs,'boybook/tx-5dr'));
  assert.throws(()=>verifyPublicationRetry(run,jobs,'other/repository'));
});

// A renamed runner in the app matrix renames its job; recovery must follow it.
test('requires exactly the app jobs the app-release matrix produces',()=>{
  const workflow = readFileSync(new URL('../../.github/workflows/app-release.yml', import.meta.url), 'utf8');
  const entries = [...workflow.matchAll(/- os: (\S+)\s+platform: (\S+)\s+arch: (\S+)\s+artifact_name: (\S+)/g)];
  assert.ok(entries.length > 0, 'app-release.yml matrix not found');
  const fromMatrix = entries.map(([, os, platform, arch, artifact]) => `app / build (${os}, ${platform}, ${arch}, ${artifact})`);
  assert.deepEqual(REQUIRED_RELEASE_JOBS.filter(name => name.startsWith('app / ')).sort(), fromMatrix.sort());
});
