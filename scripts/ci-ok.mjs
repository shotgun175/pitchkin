// ci-ok (spec 12.8): needs every job; fails when any failed, was cancelled or was skipped. The one
// skip that passes is by design: the four pull-request-only jobs on any other event, such as a push
// to main (T1). CI passes the event's name as EVENT.
import { isMain, requireEnv } from './lib/cli.mjs';

/** The jobs whose job-level condition runs them on pull requests only. */
const PULL_REQUEST_ONLY = ['dco', 'commit-lint', 'pr-metadata', 'dependency-review'];

/**
 * Sums up the needed jobs.
 *
 * @param {Record<string, { result?: string }>} needs The `needs` context as JSON.
 * @param {string} event The event's name; empty when unknown, and then no skip passes.
 * @returns {{ ok: boolean, lines: string[] }} Whether ci-ok passes, and one line per job.
 */
export function summarize(needs, event) {
  const entries = Object.entries(needs);
  if (entries.length === 0) return { ok: false, lines: ['no jobs were reported'] };
  const skipsPass = event !== '' && event !== 'pull_request';
  let ok = true;
  const lines = entries.map(([name, job]) => {
    const result = job.result ?? 'unknown';
    if (result === 'success') return `${name}: success`;
    if (result === 'skipped' && skipsPass && PULL_REQUEST_ONLY.includes(name))
      return `${name}: skipped by design`;
    ok = false;
    return `${name}: ${result}${result === 'skipped' ? ', and not by design' : ''}`;
  });
  return { ok, lines };
}

if (isMain(import.meta.url)) {
  const { ok, lines } = summarize(JSON.parse(requireEnv('NEEDS')), process.env['EVENT'] ?? '');
  for (const line of lines) console.log(line);
  if (ok) {
    console.log('ci-ok: ok');
  } else {
    console.error('ci-ok: a needed job failed, was cancelled or was skipped');
    process.exitCode = 1;
  }
}
