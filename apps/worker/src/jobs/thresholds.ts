import { HOT_STATEMENTS } from '@pitchkin/db';
import { DAY_MS, HOUR_MS, utcDay } from '../day';
import type { Metric } from '../mw/usage';
import type { Stmt } from '../ports/db';
import { LAST_RUN, readRun } from './last-run';
import { nextHourly } from './seed';
import type { JobDef, Run } from './types';

/** What the owner is told about: by its code only, which is all that a message holds. */
export type OwnerMetric =
  | 'requests'
  | 'd1_rows_read'
  | 'd1_rows_written'
  | 'neurons'
  | 'ledger_size'
  | 'job_lag'
  | 'push_auth_errors'
  | 'job_failed'
  | 'refold'
  | 'joins'
  | 'join_cap'
  | 'join_after_reset'
  | 'join_fail'
  | 'recovery_fail'
  | 'signin_fail'
  | 'wa_counter_regression'
  | 'bad_origin'
  | 'csp'
  | 'analytics_auth';

/** An alert to queue, and the time it is about. */
type Raised = { metric: OwnerMetric; at: number };

/** Queues alerts, but for those that the owner got on the same day already. */
function raise(alerts: readonly Raised[]): Stmt {
  const jobs = alerts.map(({ metric, at }) => ({
    id: `owner_alert:${metric}:${utcDay(at)}`,
    kind: 'owner_alert',
    due_at: at,
    payload: JSON.stringify({ m: metric, at }),
    created_at: at,
  }));
  return { sql: HOT_STATEMENTS.insertJobs, params: [JSON.stringify(jobs)] };
}

/** Queues the alert about a metric, unless the owner was alerted about it on this day already. */
export const ownerAlertStmt = (metric: OwnerMetric, now: number): Stmt =>
  raise([{ metric, at: now }]);

/** What each count of a day may be before the owner is told. */
const LIMITS: readonly (readonly [OwnerMetric, Metric, number])[] = [
  ['requests', 'requests', 50_000],
  ['d1_rows_read', 'd1_rows_read', 2_500_000],
  ['d1_rows_written', 'd1_rows_written', 50_000],
  ['neurons', 'neurons', 5_000],
  ['push_auth_errors', 'push_auth_errors', 5],
  ['join_fail', 'join_fail', 20],
  ['recovery_fail', 'recovery_fail', 20],
  ['signin_fail', 'signin_fail', 20],
  ['wa_counter_regression', 'wa_counter_regression', 0],
  ['bad_origin', 'bad_origin', 50],
];
/** The joins of a day that never alert, and how many times the usual number does. */
const [USUAL_JOINS, JOIN_FACTOR, JOIN_DAYS] = [30, 3, 7];
/** The violations of the content policy of a day; right after a deploy even one counts. */
const [CSP_LIMIT, DEPLOY_MS] = [20, DAY_MS];
/** The size of the ledger, in bytes, and how late a job may be, in milliseconds. */
const [LEDGER_BYTES, LAG_MS] = [300_000_000, 15 * 60_000];
/** How long no run may have been for what the last one left to say something of now, in milliseconds. */
const GAP_MS = 2 * 60_000;
/** The meta row that says when the Worker was last deployed, in milliseconds. */
const DEPLOYED = 'deployed_at';

/** The limits that the counts of a day passed, as of a time in it. */
function passed(
  count: (day: string, metric: Metric) => number,
  at: number,
  deployedAt: number,
): OwnerMetric[] {
  const day = utcDay(at);
  const over = LIMITS.filter(([, metric, limit]) => count(day, metric) > limit).map(([m]) => m);
  const before = Array.from({ length: JOIN_DAYS }, (_, i) => utcDay(at - (i + 1) * DAY_MS));
  const mean = before.reduce((sum, each) => sum + count(each, 'join'), 0) / JOIN_DAYS;
  if (count(day, 'join') > Math.max(USUAL_JOINS, JOIN_FACTOR * mean)) over.push('joins');
  const deployed = deployedAt <= at && at - deployedAt < DEPLOY_MS;
  if (count(day, 'csp') > (deployed ? 0 : CSP_LIMIT)) over.push('csp');
  return over;
}

/** The counts of the last days, by day and metric; 0 for what is not there. */
async function countsOf({ deps, now }: Run): Promise<Parameters<typeof passed>[0]> {
  const days = Array.from({ length: JOIN_DAYS + 2 }, (_, i) => utcDay(now - i * DAY_MS));
  const rows = await deps.db.all<{ day: string; metric: string; value: number }>(
    HOT_STATEMENTS.usageOfDays,
    JSON.stringify(days),
  );
  const counts = new Map(rows.map(({ day, metric, value }) => [`${day} ${metric}`, value]));
  return (day, metric) => counts.get(`${day} ${metric}`) ?? 0;
}

/**
 * Compares the counts of the day with their limits, once an hour. The first look of a day also takes the
 * day before, whose last hour nobody has looked at.
 */
export const sweepAlerts: JobDef = {
  kind: 'sweep',
  heavy: false,
  worst: { queries: 3, written: 90 },
  pausable: false,
  run: async (_job, run) => {
    const { db } = run.deps;
    const { now } = run;
    const count = await countsOf(run);
    const rows = await db.all<{ key: string; value: string }>(
      HOT_STATEMENTS.metaRead,
      JSON.stringify([DEPLOYED, LAST_RUN]),
    );
    const meta = new Map(rows.map(({ key, value }) => [key, value]));
    const deployedAt = Number(meta.get(DEPLOYED) ?? Number.NaN);
    const midnight = now - (now % DAY_MS);
    const times = now - midnight < HOUR_MS ? [now, midnight - 1] : [now];
    const alerts: Raised[] = times.flatMap((at) =>
      passed(count, at, deployedAt).map((metric) => ({ metric, at })),
    );
    if (db.usage.sizeAfter > LEDGER_BYTES) alerts.push({ metric: 'ledger_size', at: now });
    // As the run before this one left it. After a time without runs that is from before it, and the time
    // itself is no lag of the jobs: the Worker was frozen, or the check from outside has told of it.
    const { lag, stopped } = readRun(meta.get(LAST_RUN), now);
    if (stopped <= GAP_MS && lag > LAG_MS) alerts.push({ metric: 'job_lag', at: now });
    return {
      result: { r: 'again', dueAt: nextHourly(now), payload: null },
      writes: alerts.length === 0 ? [] : [raise(alerts)],
    };
  },
};
