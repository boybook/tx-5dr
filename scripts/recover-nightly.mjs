import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REQUIRED_RELEASE_JOBS } from './verify-publication-retry.mjs';

function report(message) {
  process.stdout.write(`${message}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n\n`);
}

function retryTarget(jobs) {
  const passed = name => jobs.some(job => job.name === name && job.conclusion === 'success');
  const failed = jobs.filter(job => !['success', 'skipped'].includes(job.conclusion));
  if (failed.length !== 1) return;
  const [job] = failed;
  if (['draft', 'transfer', 'publish'].includes(job.name)) {
    if (!['plan', 'activity', ...REQUIRED_RELEASE_JOBS].every(passed)) return;
    if (job.conclusion === 'failure' || (job.conclusion === 'cancelled' && job.steps?.length === 0)) return job;
    return;
  }
  if (job.conclusion === 'cancelled' && job.steps?.length === 0 &&
      (job.name === 'activity' || REQUIRED_RELEASE_JOBS.includes(job.name))) return job;
}

function eligible(run, repo, main) {
  return run.path === '.github/workflows/release.yml' && run.event === 'schedule' &&
    run.repository?.full_name === repo && run.head_repository?.full_name === repo &&
    run.head_branch === 'main' && run.head_sha === main &&
    run.status === 'completed' && run.conclusion === 'failure';
}

// The daily check also catches a missed completion event, including a failure
// after the immutable tag was created. Never rebuild a partially published SHA.
export function recover({ repo, sha, original, attempt, api, jobsFor, queue, log = report }) {
  const main = api('git/ref/heads/main').object.sha;
  if (main !== sha) return true;
  const runs = original ? [api(`actions/runs/${original}`)] :
    api(`actions/workflows/release.yml/runs?event=schedule&head_sha=${main}&status=failure&per_page=100`).workflow_runs;
  for (const run of runs) {
    if (!eligible(run, repo, main) || (original && run.run_attempt !== Number(attempt))) continue;
    const jobs = jobsFor(run.id);
    const target = retryTarget(jobs);
    if (!original && !jobs.some(job => ['draft', 'transfer', 'publish'].includes(job.name) && ['failure', 'cancelled'].includes(job.conclusion))) continue;
    if (!target || !Number.isInteger(run.run_attempt) || run.run_attempt >= 3) {
      const reason = run.run_attempt >= 3 ? 'Retry limit reached' : 'Automatic retry unavailable';
      const failed = jobs.filter(job => ['failure', 'cancelled'].includes(job.conclusion));
      log(`${reason} for run ${run.id}. Review ${failed.map(job => job.name).join(', ')}.`);
      if (!original) throw new Error(`Nightly publication requires review of run ${run.id}. Refusing to rebuild.`);
      return false;
    }
    if (target.conclusion === 'cancelled') {
      const annotations = api(`check-runs/${target.databaseId}/annotations`);
      if (!annotations.some(item => item.message.includes('not acquired by Runner'))) {
        if (!original) throw new Error(`Review cancelled publication in run ${run.id} before rebuilding.`);
        log(`No runner acquisition error confirmed for ${target.name}. Leaving run ${run.id} cancelled.`);
        return false;
      }
    }
    if (!original) {
      queue(run);
      return true;
    }
    api(`actions/jobs/${target.databaseId}/rerun`, 'POST');
    log(`Requested retry of ${target.name} in run ${run.id}, attempt ${run.run_attempt + 1}/3.`);
    return true;
  }
  return false;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const handled = recover({
    repo, sha: process.env.GITHUB_SHA, original: process.env.ORIGINAL_RUN, attempt: process.env.ORIGINAL_ATTEMPT,
    api: (endpoint, method = 'GET') => JSON.parse(gh('api', '--method', method, `repos/${repo}/${endpoint}`).trim() || 'null'),
    queue: run => appendFileSync(process.env.GITHUB_OUTPUT, `run=${run.id}\nattempt=${run.run_attempt}\n`),
    jobsFor: id => JSON.parse(gh('run', 'view', String(id), '--repo', repo, '--json', 'jobs')).jobs,
  });
  if (!process.env.ORIGINAL_RUN) appendFileSync(process.env.GITHUB_OUTPUT, `handled=${handled}\n`);
}
