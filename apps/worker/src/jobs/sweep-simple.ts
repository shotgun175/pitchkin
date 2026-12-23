import { HOT_STATEMENTS, SWEEP_STATEMENTS, type SweepPage } from '@pitchkin/db';
import { DAY_MS, utcDay } from '../day';
import type { Stmt } from '../ports/db';
import { nextDaily, nextHourly } from './seed';
import type { JobDef, Run } from './types';

/** How long a sweep waits between two pages, in milliseconds. */
const PAGE_MS = 60_000;
/** How long an ended session, a used invite, and the history of an account and of the counts are kept. */
const [ENDED_MS, HISTORY_MS] = [30 * DAY_MS, 400 * DAY_MS];
/** The most rows that go at once where a page may hold more. */
const [MAX_EVENTS, MAX_USAGE] = [1_000, 500];
/** Before the first key of any table. */
const START = '["","",""]';

/** A sweep of a table, one page a run: the page after a key, and what to write about it. */
function paged(
  written: number,
  nextTime: (now: number) => number,
  look: (run: Run, after: string) => Promise<{ last: string | null; writes: Stmt[] }>,
): JobDef {
  return {
    kind: 'sweep',
    heavy: false,
    worst: { queries: 4, written },
    pausable: false,
    run: async ({ payload }, run) => {
      const { last, writes } = await look(run, payload ?? START);
      const dueAt = last === null ? nextTime(run.now) : run.now + PAGE_MS;
      return { result: { r: 'again', dueAt, payload: last }, writes };
    },
  };
}

/** Reads a page, and gives what to write when anything on it matched. */
async function pageOf(
  { deps }: Run,
  sql: string,
  params: [after: string, limit: number],
  write: (hits: string) => Stmt[],
): Promise<{ last: string | null; found: number; writes: Stmt[] }> {
  const page = await deps.db.first<SweepPage>(sql, ...params);
  const { last = null, found = 0, hits = '[]' } = page ?? {};
  return { last, found, writes: found === 0 ? [] : write(hits) };
}

/** Deletes the counters whose window is over, each hour. */
export const sweepCounters = paged(1_100, nextHourly, (run, after) =>
  pageOf(run, SWEEP_STATEMENTS.oldCounters, [after, run.now], (hits) => [
    { sql: HOT_STATEMENTS.dropCounters, params: [hits] },
  ]),
);

/** Takes the notices of the devices whose session is over, and deletes them 30 days later, each day. */
export const sweepDevices = paged(1_800, nextDaily, (run, after) =>
  pageOf(run, SWEEP_STATEMENTS.oldDevices, [after, run.now], (hits) => [
    { sql: HOT_STATEMENTS.clearExpiredPush, params: [hits, run.now] },
    { sql: HOT_STATEMENTS.dropDevices, params: [hits, run.now - ENDED_MS] },
  ]),
);

/** Deletes invites 30 days after they were used, revoked or over, each day. */
export const sweepInvites = paged(1_100, nextDaily, (run, after) =>
  pageOf(run, SWEEP_STATEMENTS.oldInvites, [after, run.now - ENDED_MS], (hits) => [
    { sql: HOT_STATEMENTS.dropInvites, params: [hits] },
  ]),
);

/** Where the daily sweep of what is kept for a time is: at the events, then at the groups, after a key. */
type Place = { at: 'events' | 'groups'; after: string };

/**
 * Deletes the history of accounts and the counts of days after 400 days, each day. Then it queues the
 * purge of every group that should be erased and has no job for it, so that none stays by accident.
 */
export const sweepRetention: JobDef = {
  kind: 'sweep',
  heavy: false,
  worst: { queries: 4, written: 1_600 },
  pausable: false,
  run: async ({ payload }, run) => {
    const { now } = run;
    const { at, after } = (JSON.parse(payload ?? 'null') as Place | null) ?? {
      at: 'events',
      after: START,
    };
    const goOn = (place: Place): string => JSON.stringify(place);
    const again = (next: string | null, writes: Stmt[]) => ({
      result: {
        r: 'again' as const,
        dueAt: next === null ? nextDaily(now) : now + PAGE_MS,
        payload: next,
      },
      writes,
    });
    if (at === 'groups') {
      const { last, writes } = await pageOf(
        run,
        SWEEP_STATEMENTS.lostPurges,
        [after, now],
        (jobs) => [{ sql: HOT_STATEMENTS.upsertJobs, params: [jobs] }],
      );
      return again(last === null ? null : goOn({ at, after: last }), writes);
    }
    const old = now - HISTORY_MS;
    const page = await pageOf(run, SWEEP_STATEMENTS.oldEvents, [after, old], (hits) => [
      { sql: HOT_STATEMENTS.dropEvents, params: [hits] },
    ]);
    const writes =
      payload === null
        ? [{ sql: HOT_STATEMENTS.dropUsage, params: [utcDay(old), MAX_USAGE] }, ...page.writes]
        : page.writes;
    // The page may have more old events than one run takes, so it is looked at again.
    if (page.found === MAX_EVENTS) return again(goOn({ at, after }), writes);
    if (page.last === null) return again(goOn({ at: 'groups', after: START }), writes);
    return again(goOn({ at, after: page.last }), writes);
  },
};
