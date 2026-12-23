import { HOT_STATEMENTS } from '@pitchkin/db';
import { HOUR_MS, utcDay } from '../day';
import { DbError } from '../db/errors';
import type { Deps } from '../deps';
import { pinEnvironment } from '../mw/envpin';
import { flushUsage } from '../mw/usage';
import type { Stmt } from '../ports/db';
import { errorLine, type InternalCode, type LogCode, type RunLine } from '../ports/logger';
import { JOB_END, RUN_END, RunBudget } from './budget';
import {
  finish,
  guardLease,
  leaseJobs,
  MAX_FAILURES,
  release,
  repeat,
  retry,
  turnsOver,
} from './lease';
import { JOBS } from './registry';
import { seedStmts } from './seed';
import { ownerAlertStmt } from './thresholds';
import type { JobDef, JobResult, LeasedJob, Run } from './types';

/** The rows written and read in a day above which what can wait does: half of D1's Free plan. */
const PAUSE_ABOVE = { written: 50_000, read: 2_500_000 };

/** The code of what a job threw, one of the fixed list. Its own words may quote anything. */
function codeOf(error: unknown): InternalCode {
  const { code } = errorLine('', error);
  return code === 'none' || code === 'unknown' ? 'job_threw' : (code as InternalCode);
}

/** Notes a job that failed, by its code. */
const note = ({ deps }: Run, code: LogCode): void =>
  deps.log.error({ rid: '', name: 'JobError', code });

/** The statements that end a job as its result says, and the outcome that the log shows. */
async function ending(
  run: Run,
  job: LeasedJob,
  def: JobDef | undefined,
  result: JobResult,
): Promise<{ stmts: Stmt[]; outcome: string }> {
  const { now } = run;
  if (result.r === 'done') return { stmts: [finish(job)], outcome: 'done' };
  if (result.r === 'again') return { stmts: [repeat(job, result)], outcome: 'again' };
  const again = { stmts: [retry(job, result.code, now)], outcome: 'retry' };
  if (result.r === 'retry' && job.attempts + 1 < MAX_FAILURES) return again;
  try {
    const last = (await def?.last?.(job, result.code, run)) ?? [];
    return {
      stmts: [finish(job), ...last, ownerAlertStmt('job_failed', now)],
      outcome: 'final',
    };
  } catch (error) {
    // Without its last words the job would be lost, so it stays.
    note(run, codeOf(error));
    return again;
  }
}

/**
 * Stores the end of a job in one batch with its writes. A job that is no longer this run's gets neither:
 * somebody canceled it, queued it anew, or took it over from a run that was too slow.
 */
async function settle(
  run: Run,
  job: LeasedJob,
  def: JobDef | undefined,
  { result, writes }: { result: JobResult; writes: Stmt[] },
): Promise<string> {
  const { stmts, outcome } = await ending(run, job, def, result);
  await run.deps.db.batch([guardLease(job), ...writes, ...stmts]);
  if (outcome === 'final') run.count('job_failed');
  return outcome;
}

/** Does one job and stores what became of it. Whatever goes wrong is the job's failure, never the run's. */
async function work(run: Run, job: LeasedJob, def: JobDef | undefined): Promise<string> {
  const { db, log } = run.deps;
  const fault = (error: unknown): { result: JobResult; writes: Stmt[] } => {
    const code = codeOf(error);
    note(run, code);
    return { result: { r: 'retry', code }, writes: [] };
  };
  let end: { result: JobResult; writes: Stmt[] };
  db.hold(JOB_END.queries + RUN_END.queries);
  try {
    end =
      def === undefined
        ? { result: { r: 'final', code: 'kind_unknown' }, writes: [] }
        : await def.run(job, run);
    if ('code' in end.result) note(run, end.result.code);
  } catch (error) {
    end = fault(error);
  }
  db.hold(RUN_END.queries);
  try {
    return await settle(run, job, def, end);
  } catch (error) {
    if (error instanceof DbError && error.kind === 'guard') return 'stale';
    end = fault(error);
  }
  try {
    return await settle(run, job, def, end);
  } catch (error) {
    if (error instanceof DbError && error.kind === 'guard') return 'stale';
    // The lease runs out by itself.
    log.error(errorLine('', error));
    return 'stuck';
  }
}

/**
 * Says, once in a run, whether so many rows were written or read today that heavy work waits; null when
 * the database does not tell.
 */
function pauseCheck({ deps, now }: Run): () => Promise<boolean | null> {
  let answer: Promise<boolean | null> | null = null;
  const look = async (): Promise<boolean> => {
    const { db } = deps;
    const row = await db.first<{
      written: number | null;
      read: number | null;
      paused: string | null;
    }>(HOT_STATEMENTS.dayRows, utcDay(now));
    const { written, read } = PAUSE_ABOVE;
    const pause = (row?.written ?? 0) > written || (row?.read ?? 0) > read;
    const noted = row?.paused === '1';
    if (pause && !noted) await db.run(HOT_STATEMENTS.metaSet, 'write_budget_paused', '1');
    if (!pause && noted) await db.run(HOT_STATEMENTS.metaDrop, 'write_budget_paused');
    return pause;
  };
  return () =>
    (answer ??= look().catch((error: unknown) => {
      deps.log.error(errorLine('', error));
      return null;
    }));
}

/**
 * Does the jobs of a run in order, for as long as its budget covers the next one. One that sends when no
 * message is left to send goes back alone: those behind it may have nothing to send. One that sends
 * leaves a message for each account that waits behind it, and for the owner.
 */
async function workAll(
  run: Run,
  jobs: readonly LeasedJob[],
  defs: ReadonlyMap<string, JobDef>,
): Promise<string[]> {
  const { deps, now, budget } = run;
  const mustWait = pauseCheck(run);
  const outcomes: string[] = [];
  const back: LeasedJob[] = [];
  const giveBack = (...some: LeasedJob[]): void => {
    back.push(...some);
    outcomes.push(...some.map(() => 'released'));
  };
  const defOf = ({ id, kind }: LeasedJob): JobDef | undefined => defs.get(id) ?? defs.get(kind);
  const sendsOf = (job: LeasedJob): boolean => defOf(job)?.sends === true;
  for (const [at, job] of jobs.entries()) {
    const def = defOf(job);
    if (!budget.covers(def ?? { worst: { queries: 0, written: 0 }, pausable: false })) {
      giveBack(...jobs.slice(at));
      break;
    }
    const behind = jobs
      .slice(at + 1)
      .filter(({ ref_id: ref }) => ref === null || ref !== job.ref_id);
    run.keep = new Set(behind.filter(sendsOf).map(({ id, ref_id: ref }) => ref ?? id)).size;
    // The message kept for the owner is not taken by the last alert before it.
    const kept = job.kind === 'alert' && behind.some(({ kind }) => kind === 'owner_alert') ? 1 : 0;
    if (def?.sends === true && budget.pushesLeft <= kept) {
      giveBack(job);
      continue;
    }
    const paused = def?.pausable === true && (await mustWait());
    if (paused === null) {
      giveBack(...jobs.slice(at));
      break;
    }
    if (def !== undefined && paused) {
      const later: JobResult = { r: 'again', dueAt: now + HOUR_MS, payload: job.payload };
      const outcome = await work(run, job, {
        ...def,
        run: () => Promise.resolve({ result: later, writes: [] }),
      });
      outcomes.push(outcome === 'again' ? 'paused' : outcome);
    } else outcomes.push(await work(run, job, def));
    deps.db.hold(0);
  }
  deps.db.hold(0);
  const last = [
    ...(back.length > 0 ? [release(back)] : []),
    ...(run.served.size > 0 ? [turnsOver([...run.served], now)] : []),
  ];
  if (last.length > 0) await deps.db.batch(last);
  return outcomes;
}

/** Says whether this run may touch the ledger. */
async function mayRun({ env, db, log }: Deps): Promise<boolean> {
  if (env.maintenance) return false;
  if (await pinEnvironment({ env, db })) return true;
  log.error({ rid: '', name: 'Pin', code: 'misconfigured' });
  return false;
}

/**
 * One run of the cron trigger, each minute: it seeds what is due by the clock, takes some jobs, does
 * those that fit its budget and prints one line. A run without jobs writes nothing: what it counted
 * stays in this isolate until something else is stored.
 */
export async function runDispatcher(
  deps: Deps,
  now: number,
  defs: ReadonlyMap<string, JobDef> = JOBS,
): Promise<RunLine> {
  const { env, db, usage, log, clock } = deps;
  const budget = new RunBudget(db, env.pushPerRun);
  const run: Run = {
    deps,
    now,
    budget,
    limited: new Set(),
    meta: null,
    served: new Set(),
    keep: 0,
    count: (metric, n = 1) => usage.add(metric, n),
  };
  let jobs: LeasedJob[] = [];
  let outcomes: string[] = [];
  let counted = { queries: 0, rowsRead: 0, rowsWritten: 0 };
  const countQueries = (): void => {
    const { queries, rowsRead, rowsWritten } = db.usage;
    usage.add('d1_queries', queries - counted.queries);
    usage.add('d1_rows_read', rowsRead - counted.rowsRead);
    usage.add('d1_rows_written', rowsWritten - counted.rowsWritten);
    counted = { queries, rowsRead, rowsWritten };
  };

  usage.add('requests', 1);
  try {
    if (await mayRun(deps)) {
      await db.batch(seedStmts(now));
      jobs = await leaseJobs(db, now);
      outcomes = await workAll(run, jobs, defs);
    }
  } catch (error) {
    log.error(errorLine('', error));
  }
  db.hold(0);
  countQueries();
  if (jobs.length > 0) {
    try {
      await flushUsage(deps, now);
    } catch (error) {
      log.error(errorLine('', error));
    }
    countQueries();
  }

  const line: RunLine = {
    t: 'cron',
    jobs: jobs.map(({ kind }) => kind),
    outcomes,
    pushes: env.pushPerRun - budget.pushesLeft,
    q: db.usage.queries,
    rr: db.usage.rowsRead,
    rw: db.usage.rowsWritten,
    ext: db.fetches,
    ms: clock.now() - now,
    env: env.environment,
    build: env.build,
  };
  log.run(line);
  return line;
}
