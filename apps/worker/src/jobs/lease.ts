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
function place({ kind }: LeasedJob): number {
  if (HEAVY.has(kind)) return PRIORITY.length + 1;
  const at = PRIORITY.indexOf(kind);
  return at === -1 ? PRIORITY.length : at;
}

/** Whether an alert is left only for who was tried already: 1 or 0, and 0 for any other job. */
const tried = ({ rank }: LeasedJob): number => rank & 1;

/** Since when a job waits for its turn, which for an alert is not before its account's last turn ended. */
const since = ({ due_at, turn_at }: LeasedJob): number => Math.max(due_at, turn_at ?? 0);

/** In one of so many minutes the jobs that are no alerts go before all alerts but the first. */
const OTHERS_EVERY = 5;

/**
 * Takes the jobs of this run, the first to do first: by kind, then the one that waits longest, but
 * alerts that failed after the others. Both statements are one batch: when it fails, the next run looks
 * at the same accounts. Some accounts can have an alert due in each minute for days, and what is left then is too little for a purge.
 * So in every fifth minute the other jobs come right after the first alert.
 */
export async function leaseJobs(db: Db, now: number): Promise<LeasedJob[]> {
  const [, leased] = await db.batch([
    { sql: HOT_STATEMENTS.alertWalk, params: [] },
    { sql: HOT_STATEMENTS.leaseJobs, params: [now] },
  ]);
  const jobs = (leased?.rows ?? []) as LeasedJob[];
  jobs.sort(
    (a, b) =>
      place(a) - place(b) || tried(a) - tried(b) || since(a) - since(b) || (a.id < b.id ? -1 : 1),
  );
  if (Math.floor(now / 60_000) % OTHERS_EVERY !== 0) return jobs;
  const alerts = jobs.filter(({ kind }) => kind === 'alert');
  const others = jobs.filter(({ kind }) => kind !== 'alert');
  return [...alerts.slice(0, 1), ...others, ...alerts.slice(1)];
}

/** A list of leases, as the statements over them take it. */
const leases = (jobs: readonly LeasedJob[]): string =>
  JSON.stringify(jobs.map(({ id, locked_until: l }) => ({ id, l })));

/** Gives back the jobs that this run does not start. */
export const release = (jobs: readonly LeasedJob[]): Stmt => ({
  sql: HOT_STATEMENTS.releaseJobs,
  params: [leases(jobs)],
});

/** How long the accounts that had their turn come after those that wait since, in milliseconds. */
const TURN_MS = 60_000;

/** Notes the accounts whose alerts had their turn in a run. */
export const turnsOver = (accounts: readonly string[], now: number): Stmt => ({
  sql: HOT_STATEMENTS.alertTurns,
  params: [JSON.stringify(accounts), now + TURN_MS],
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
  { dueAt, payload, tried: all }: Omit<Extract<JobResult, { r: 'again' }>, 'r'>,
): Stmt => ({
  sql: HOT_STATEMENTS.repeatJob,
  params: [id, l, dueAt, payload, all === true ? 1 : 0],
});

/** Has a job try again after a failure, the later the more there were. */
export function retry(job: LeasedJob, code: InternalCode, now: number): Stmt {
  const wait = BACKOFF_MS[Math.min(job.attempts, BACKOFF_MS.length - 1)] ?? 0;
  return { sql: HOT_STATEMENTS.retryJob, params: [job.id, job.locked_until, now + wait, code] };
}
