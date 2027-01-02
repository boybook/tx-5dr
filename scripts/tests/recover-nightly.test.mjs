import test from 'node:test';
import assert from 'node:assert/strict';
import { recover } from '../recover-nightly.mjs';
import { REQUIRED_RELEASE_JOBS } from '../verify-publication-retry.mjs';

const repo = 'example/tx-5dr';
const sha = 'a'.repeat(40);
const run = {
  id: 42, repository: { full_name: repo }, head_repository: { full_name: repo },
  path: '.github/workflows/release.yml', head_sha: sha, head_branch: 'main',
  event: 'schedule', status: 'completed', conclusion: 'failure', run_attempt: 1,
};
const gates = ['plan', 'activity', ...REQUIRED_RELEASE_JOBS].map(name => ({ name, conclusion: 'success' }));
const publish = { name: 'publish', databaseId: 123, conclusion: 'failure' };

function check({ daily = false, changes = {}, jobs = [...gates, publish], message = '', main = sha } = {}) {
  const calls = [];
  const candidate = { ...run, ...changes };
  const handled = recover({
    log() {},
    repo, sha, original: daily ? undefined : '42', attempt: '1',
    api(path, method) {
      if (path === 'git/ref/heads/main') return { object: { sha: main } };
      if (path === 'actions/runs/42') return candidate;
      if (path.startsWith('actions/workflows/release.yml/runs?')) return { workflow_runs: [candidate] };
      if (path.endsWith('/annotations')) return [{ message }];
      assert.equal(method, 'POST');
      calls.push(path);
    },
    queue(run) { calls.push([run.id, run.run_attempt]); },
    jobsFor(id) { assert.equal(id, 42); return jobs; },
  });
  return { handled, calls };
}

test('completion and next schedule resume only the original publish job', () => {
  assert.deepEqual(check(), { handled: true, calls: ['actions/jobs/123/rerun'] });
  assert.deepEqual(check({ daily: true }), { handled: true, calls: [[42, 1]] });
  assert.throws(() => check({ daily: true, changes: { run_attempt: 3 } }), /Refusing to rebuild/);
  assert.throws(() => check({ daily: true, jobs: [publish] }), /Refusing to rebuild/);
});

test('only an unacquired runner can retry a cancelled job', () => {
  for (const name of ['activity', REQUIRED_RELEASE_JOBS.find(n => n.includes('xcode-27'))]) {
    const jobs = [{ name, conclusion: 'cancelled', steps: [], databaseId: 456 }];
    const message = 'The job was not acquired by Runner of type hosted even after multiple attempts';
    assert.deepEqual(check({ jobs, message }).calls, ['actions/jobs/456/rerun']);
    assert.deepEqual(check({ jobs, message: 'Cancelled by user' }).calls, []);
    assert.deepEqual(check({ jobs, message, daily: true }).calls, []);
  }
});

test('ignore stale attempts, unrelated workflows, failed validation and superseded main', () => {
  for (const changes of [{ event: 'pull_request' }, { event: 'workflow_dispatch' }, { head_branch: 'develop' },
    { head_sha: 'b'.repeat(40) }, { head_repository: { full_name: 'another/repo' } },
    { path: 'other.yml' }, { run_attempt: 2 }, { conclusion: 'cancelled' }]) {
    assert.deepEqual(check({ changes }).calls, []);
  }
  assert.deepEqual(check({ main: 'b'.repeat(40) }).calls, []);
  assert.deepEqual(check({ jobs: [{ name: 'verify', conclusion: 'failure' }] }).calls, []);
  assert.deepEqual(check({ jobs: [...gates.slice(1), publish] }).calls, []);
});

test('publish runner cancellation requires confirmation before reusing the original artifacts', () => {
  const jobs = [...gates, { ...publish, conclusion: 'cancelled', steps: [] }];
  assert.deepEqual(check({ jobs }).calls, []);
  assert.throws(() => check({ daily: true, jobs }), /cancelled publication/);
  const message = 'The job was not acquired by Runner of type hosted even after multiple attempts';
  assert.deepEqual(check({ jobs, message }).calls, ['actions/jobs/123/rerun']);
});

test('nightly retries the failed draft or transfer without rebuilding products', () => {
  for (const name of ['draft', 'transfer']) {
    const jobs = [...gates, { ...publish, name }, { name: 'publish', conclusion: 'skipped' }];
    assert.deepEqual(check({ jobs }).calls, ['actions/jobs/123/rerun']);
    assert.deepEqual(check({ jobs, daily: true }).calls, [[42, 1]]);
  }
});
