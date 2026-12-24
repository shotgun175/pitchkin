import { HOT_STATEMENTS } from '@pitchkin/db';
import type { Stmt } from '../ports/db';

/** The meta row in which a run leaves what the health route shows. */
export const LAST_RUN = 'last_run';
/** The longest time between two writes of the row while runs go on, in milliseconds. */
const WRITTEN_EVERY = 5 * 60_000;

/** The row: when a run wrote it, since when a job waits, and whether an alert to the owner is open. */
type LastRun = { at: number; since: number | null; open: 0 | 1 };

/** Has a run leave the row, when it says something new or is about to be too old. */
export const noteRun = (now: number): Stmt => ({ sql: HOT_STATEMENTS.noteRun, params: [now] });

/**
 * What the row says at a time: how late the jobs are, in milliseconds, for how long of that no run was,
 * and whether an alert is open. The jobs are as late as the one that waits longest, and also as late as
 * runs stopped ago: a dispatcher that is dead leaves a row that gets old. Without a row there was no run
 * yet, and nothing is known.
 */
export function readRun(
  row: unknown,
  now: number,
): { lag: number; stopped: number; open: boolean } {
  if (typeof row !== 'string') return { lag: 0, stopped: 0, open: false };
  const { at, since, open } = JSON.parse(row) as LastRun;
  const stopped = Math.max(0, now - at - WRITTEN_EVERY);
  return { lag: Math.max(now - (since ?? now), stopped), stopped, open: open === 1 };
}
