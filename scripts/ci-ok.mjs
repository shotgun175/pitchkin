// ci-ok (spec 12.8): needs every job; fails when any failed or was cancelled. A job skipped by
// design counts as passing, which is how the four pull-request-only jobs pass on a push to main (T1).
import { isMain, requireEnv } from './lib/cli.mjs';

/**
 * Sums up the needed jobs.
 *
 * @param {Record<string, { result?: string }>} needs The `needs` context as JSON.
 * @returns {{ ok: boolean, lines: string[] }} Whether ci-ok passes, and one line per job.
 */
export function summarize(needs) {
  const entries = Object.entries(needs);
  if (entries.length === 0) return { ok: false, lines: ['no jobs were reported'] };
  return {
    ok: entries.every(([, job]) => job.result === 'success' || job.result === 'skipped'),
    lines: entries.map(([name, job]) => `${name}: ${job.result ?? 'unknown'}`),
  };
}

if (isMain(import.meta.url)) {
  const { ok, lines } = summarize(JSON.parse(requireEnv('NEEDS')));
  for (const line of lines) console.log(line);
  if (ok) {
    console.log('ci-ok: ok');
  } else {
    console.error('ci-ok: a needed job failed or was cancelled');
    process.exitCode = 1;
  }
}
