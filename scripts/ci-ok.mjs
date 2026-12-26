// ci-ok (spec 12.8): needs every job; fails when any failed, was cancelled or was skipped. Two skips pass,
// by design: the four pull-request-only jobs on any other event, such as a push to main (T1), and the
// browser suites when the changes job says that only texts changed. CI passes the event's name as EVENT.
//
// A suite that runs in parts has a job of its old name, app or e2e, that sums up its parts with this script.
import { isMain, requireEnv } from './lib/cli.mjs';

/** The jobs whose job-level condition runs them on pull requests only. */
const PULL_REQUEST_ONLY = ['dco', 'commit-lint', 'pr-metadata', 'dependency-review'];

/** The jobs that do not run when only texts changed, which the output docs_only of the changes job says. */
const NOT_FOR_TEXTS = ['e2e-parts'];

/**
 * Sums up the needed jobs.
 *
 * @param {Record<string, { result?: string, outputs?: Record<string, string> }>} needs The `needs` context as
 *   JSON. A job with a matrix is in it once, as failed when one of its parts failed.
 * @param {string} event The event's name; empty when unknown, and then no skip passes.
 * @returns {{ ok: boolean, lines: string[] }} Whether ci-ok passes, and one line per job.
 */
export function summarize(needs, event) {
  const entries = Object.entries(needs);
  if (entries.length === 0) return { ok: false, lines: ['no jobs were reported'] };
  const skipsPass = event !== '' && event !== 'pull_request';
  // A changes job that failed is a needed job as well, so its answer cannot let anything pass.
  const isTexts = needs['changes']?.outputs?.docs_only === 'true';
  const mayBeSkipped = [...(skipsPass ? PULL_REQUEST_ONLY : []), ...(isTexts ? NOT_FOR_TEXTS : [])];
  let ok = true;
  const lines = entries.map(([name, job]) => {
    const result = job.result ?? 'unknown';
    if (result === 'success') return `${name}: success`;
    if (result === 'skipped' && mayBeSkipped.includes(name)) return `${name}: skipped by design`;
    ok = false;
    return `${name}: ${result}${result === 'skipped' ? ', and not by design' : ''}`;
  });
  return { ok, lines };
}

if (isMain(import.meta.url)) {
  const { ok, lines } = summarize(JSON.parse(requireEnv('NEEDS')), process.env['EVENT'] ?? '');
  const self = process.env['GITHUB_JOB'] ?? 'ci-ok';
  for (const line of lines) console.log(line);
  if (ok) {
    console.log(`${self}: ok`);
  } else {
    console.error(`${self}: a needed job failed, was cancelled or was skipped`);
    process.exitCode = 1;
  }
}
