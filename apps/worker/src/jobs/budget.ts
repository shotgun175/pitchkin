import { MAX_QUERIES } from '../budgets';
import type { CountingDb } from '../db/counting';
import { DbError } from '../db/errors';
import type { JobDef } from './types';

/** The most rows one run writes. */
const MAX_WRITTEN = 2_000;

/**
 * What must still be possible after a job's own work, whatever it used: its end, once more as a failure
 * when the first did not work, and the end of the run, which gives back jobs and stores its costs.
 */
export const JOB_END = { queries: 6, written: 12 };
export const RUN_END = { queries: 4, written: 60 };
/** What a run did at least before its first job: the pin, the seeding and the lease of 8 jobs. */
const RUN_START = { queries: 3, written: 8 };
/** The look at the rows written today, and the note that heavy work waits. */
const PAUSE_CHECK = 2;

/** What a job may take of a budget: its worst case and all that must follow it. */
function needs({ worst, pausable }: Pick<JobDef, 'worst' | 'pausable'>): JobDef['worst'] {
  return {
    queries: worst.queries + (pausable ? PAUSE_CHECK : 0) + JOB_END.queries + RUN_END.queries,
    written: worst.written + JOB_END.written + RUN_END.written,
  };
}

/** Says whether a run that has done nothing yet may start a job. One that it may not would never run. */
export function freshRunCovers(def: JobDef): boolean {
  const { queries, written } = needs(def);
  return queries <= MAX_QUERIES - RUN_START.queries && written <= MAX_WRITTEN - RUN_START.written;
}

/** What one run may still do. It counts what was done, since a Worker cannot measure its own time. */
export class RunBudget {
  readonly #db: CountingDb;
  /** How many push messages may still be sent. */
  pushesLeft: number;

  /** Starts the budget of a run on its database. */
  constructor(db: CountingDb, pushes: number) {
    this.#db = db;
    this.pushesLeft = pushes;
  }

  /** How many queries and calls to other services may still be made. */
  queriesLeft(): number {
    return this.#db.left;
  }

  /** How many rows may still be written. */
  get writtenLeft(): number {
    return MAX_WRITTEN - this.#db.usage.rowsWritten;
  }

  /** Says whether the worst case of a job still fits, and what must follow it. */
  covers(job: Pick<JobDef, 'worst' | 'pausable' | 'sends'>): boolean {
    if (job.sends === true && this.pushesLeft < 1) return false;
    const { queries, written } = needs(job);
    return queries <= this.queriesLeft() && written <= this.writtenLeft;
  }

  /** Counts calls to other services, before they are made. */
  takeFetch(n = 1): void {
    this.#db.takeFetch(n);
  }

  /** Counts one push message, before it is sent. */
  takePush(): void {
    if (this.pushesLeft < 1) throw new DbError('limit', 'query_budget');
    this.takeFetch();
    this.pushesLeft -= 1;
  }
}
