import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { makeDeps, overrideDeps, type Deps } from '../../src/deps';
import { runDispatcher } from '../../src/jobs/dispatcher';
import { JOBS } from '../../src/jobs/registry';
import type { JobDef, JobResult } from '../../src/jobs/types';
import { Usage } from '../../src/mw/usage';
import type { RunLine } from '../../src/ports/logger';
import { ledger } from './db';
import { memoryLogger } from './fakes';
import { rowsOf } from './signin';

/** A minute of a Thursday in which nothing is seeded, and the alerts come first. */
export const QUIET = TEST_EPOCH + 31 * 60_000;
export const MINUTE = 60_000;
export const HOUR = 3_600_000;

/** A job as a test queues it. */
export type Queued = {
  id: string;
  kind: string;
  due_at?: number;
  group_id?: string | null;
  ref_id?: string | null;
  payload?: object | null;
  attempts?: number;
};

/**
 * Queues jobs, due since a minute before the quiet one unless they say otherwise. An alert always has an
 * account, so one that names none gets one of its own.
 */
export async function queue(...jobs: Queued[]): Promise<void> {
  await ledger().batch(
    jobs.map(({ id, kind, due_at, group_id, ref_id, payload, attempts }) => ({
      sql: 'INSERT INTO jobs (id, kind, due_at, group_id, ref_id, payload, attempts, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
      params: [
        id,
        kind,
        due_at ?? QUIET - MINUTE,
        group_id ?? null,
        ref_id ?? (kind === 'alert' ? id : null),
        payload == null ? null : JSON.stringify(payload),
        attempts ?? 0,
        TEST_EPOCH,
      ],
    })),
  );
}

/** What a run printed, and its line. */
export type Ran = RunLine & { log: ReturnType<typeof memoryLogger>; usage: Usage };

/** One run of the dispatcher at a time, with the jobs of a test in the place of the real ones. */
export async function runAt(
  now: number = QUIET,
  jobs: ReadonlyMap<string, JobDef> = JOBS,
  parts: Partial<Deps> = {},
): Promise<Ran> {
  const [log, usage] = [memoryLogger(), new Usage()];
  overrideDeps({ clock: testClock(now), log, usage, ...parts });
  const line = await runDispatcher(makeDeps(env as Env), now, jobs);
  return { ...line, log, usage };
}

/** Jobs of a test, by their kinds. */
export const jobsOf = (...defs: JobDef[]): ReadonlyMap<string, JobDef> =>
  new Map(defs.map((def) => [def.kind, def]));

/** A job that does what a test says. */
export function fakeJob(
  kind: string,
  run: JobDef['run'] | JobResult = { r: 'done' },
  o: Partial<JobDef> = {},
): JobDef {
  return {
    kind,
    heavy: false,
    worst: { queries: 1, written: 1 },
    pausable: false,
    run: typeof run === 'function' ? run : () => Promise.resolve({ result: run, writes: [] }),
    ...o,
  };
}

/** The jobs there are, by id: when each is due, its failures, its last error and its payload. */
export async function waiting(): Promise<Record<string, unknown>> {
  return Object.fromEntries(
    (await rowsOf('jobs')).map(({ id, due_at, attempts, last_error, payload }) => [
      id,
      { due_at, attempts, last_error, payload },
    ]),
  );
}

/** Leases what is due, as another run does. */
export const leaseAt = (now: number): Promise<unknown[]> =>
  ledger().all(HOT_STATEMENTS.leaseJobs, now);
