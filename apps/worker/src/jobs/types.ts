import type { Deps } from '../deps';
import type { Metric } from '../mw/usage';
import type { Stmt } from '../ports/db';
import type { InternalCode } from '../ports/logger';
import type { RunBudget } from './budget';

/** A job that this run has for 2 minutes. */
export type LeasedJob = {
  id: string;
  kind: string;
  due_at: number;
  group_id: string | null;
  ref_id: string | null;
  payload: string | null;
  /** The failures in a row so far. */
  attempts: number;
  /** When the lease ends, which also tells it from any other lease of the job. */
  locked_until: number;
  /** For an alert, how soon it comes among those of its account; odd once all that are left were tried. */
  rank: number;
  /** For an alert, when the last turn of its account counts as over. */
  turn_at: number | null;
};

/**
 * What became of a job: it is over; it goes on at a time, with what it needs to know by then, and for an
 * alert whether all that are left were tried; it failed and is tried again; or it failed for good.
 */
export type JobResult =
  | { r: 'done' }
  | { r: 'again'; dueAt: number; payload: string | null; tried?: boolean }
  | { r: 'retry'; code: InternalCode }
  | { r: 'final'; code: InternalCode };

/** What a job works with. */
export type Run = {
  deps: Deps;
  now: number;
  budget: RunBudget;
  /** The push services that asked to wait, by origin. They get nothing more in this run. */
  limited: Set<string>;
  /** What sending needs of the meta rows, once it was read. */
  meta: ReadonlyMap<string, string> | null;
  /** The accounts whose alerts had their turn in this run. */
  served: Set<string>;
  /** How many messages the job at hand leaves for the ones behind it, as long as it can send one itself. */
  keep: number;
  /** Counts something for the day. */
  count(metric: Metric, n?: number): void;
};

/** How one kind of job is done. */
export type JobDef = {
  kind: string;
  /** Whether the lease takes only one of these in a run. */
  heavy: boolean;
  /** The most queries, calls to other services and rows written of one run, its own writes included. */
  worst: { queries: number; written: number };
  /** Whether it waits when many rows were written today. */
  pausable: boolean;
  /** Whether it sends push messages, of which a run has only so many. */
  sends?: boolean;
  /**
   * Does the job. Its writes happen in one batch with the end of the job, and only while the job is still
   * this run's.
   */
  run(job: LeasedJob, run: Run): Promise<{ result: JobResult; writes: Stmt[] }>;
  /** What is left to write when it failed for good; the job's row is deleted before it. */
  last?(job: LeasedJob, code: InternalCode, run: Run): Promise<Stmt[]>;
};
