import { HOT_STATEMENTS } from '@pitchkin/db';
import type { Db, Stmt } from '../ports/db';
import type { InternalCode } from '../ports/logger';
import type { JobResult, LeasedJob } from './types';

/** How long a job waits after each failure in a row, in milliseconds. */
export const BACKOFF_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000];
/** The failures in a row that end a job. */
export const MAX_FAILURES = 5;

/** The kinds in the order in which the lease prefers them. The ones it does not name come after. */
const PRIORITY = ['alert', 'owner_alert', 'notify', 'remind', 'recur', 'fx'];
/** The kinds that do a lot at once. The lease takes one of them, and it comes last. */
const HEAVY: ReadonlySet<string> = new Set(['purge_group', 'purge_account', 'bulk', 'filepurge']);

/** The place of a job among those of one run. */
function rank({ kind }: LeasedJob): number {
  if (HEAVY.has(kind)) return PRIORITY.length + 1;
  const at = PRIORITY.indexOf(kind);
  return at === -1 ? PRIORITY.length : at;
}

/**
 * Takes the jobs of this run, the first to do first: by kind, then the alerts of the accounts that have
 * the fewest, then the one that waits longest.
 */
export async function leaseJobs(db: Db, now: number): Promise<LeasedJob[]> {
  const jobs = await db.all<LeasedJob>(HOT_STATEMENTS.leaseJobs, now);
  return jobs.sort(
    (a, b) =>
      rank(a) - rank(b) || (a.n ?? 0) - (b.n ?? 0) || a.due_at - b.due_at || (a.id < b.id ? -1 : 1),
  );
}

/** A list of leases, as the statements over them take it. */
const leases = (jobs: readonly LeasedJob[]): string =>
  JSON.stringify(jobs.map(({ id, locked_until: l }) => ({ id, l })));

/** Gives back the jobs that this run does not start. */
export const release = (jobs: readonly LeasedJob[]): Stmt => ({
  sql: HOT_STATEMENTS.releaseJobs,
  params: [leases(jobs)],
});

/** Refuses a batch when the job is no longer this run's. */
export const guardLease = ({ id, locked_until: l }: LeasedJob): Stmt => ({
  sql: HOT_STATEMENTS.guardLease,
  params: [id, l],
});

/** Deletes a job. */
export const finish = (job: LeasedJob): Stmt => ({
  sql: HOT_STATEMENTS.finishJobs,
  params: [leases([job])],
});

/** Has a job go on at a time. */
export const repeat = (
  { id, locked_until: l }: LeasedJob,
  { dueAt, payload }: Omit<Extract<JobResult, { r: 'again' }>, 'r'>,
): Stmt => ({ sql: HOT_STATEMENTS.repeatJob, params: [id, l, dueAt, payload] });

/** Has a job try again after a failure, the later the more there were. */
export function retry(job: LeasedJob, code: InternalCode, now: number): Stmt {
  const wait = BACKOFF_MS[Math.min(job.attempts, BACKOFF_MS.length - 1)] ?? 0;
  return { sql: HOT_STATEMENTS.retryJob, params: [job.id, job.locked_until, now + wait, code] };
}
