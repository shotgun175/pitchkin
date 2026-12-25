import { HOT_STATEMENTS, SWEEP_STATEMENTS, type GroupRow, type SweepPage } from '@pitchkin/db';
import { DAY_MS } from '../day';
import { GROUP_COUNTERS } from '../limits';
import type { Stmt } from '../ports/db';
import type { InternalCode } from '../ports/logger';
import type { JobDef, JobResult, LeasedJob, Run } from './types';

/** The most files whose parts one step deletes, and the most databases it asks for that. */
const [FILES_PER_STEP, SLOTS_PER_STEP] = [20, 4];
/** The most rows that one step deletes of a table, and of all of them. */
const [ROWS_PER_TABLE, ROWS_PER_STEP] = [500, 1_500];
/** The most pages of whole tables that one step goes through, and the hits after which it stops. */
const [PAGES_PER_STEP, ENOUGH_HITS] = [5, 500];
/** The most counters, and the most jobs, that one step finds by the id of the group. */
const MENTIONS_AT_ONCE = 500;
/** What the names of the counters of a group start with. */
const COUNTERS = JSON.stringify(GROUP_COUNTERS.map((name) => `${name}:`));
/** Before the first key of any table. */
const START = '["","",""]';

/** What a step does. */
type Step = { result: JobResult; writes: Stmt[] };
/** Where the search for the last mentions of a group is: at a table, after a key. */
type Place = { table: number; after: string };
/** A row of filesInSlots. */
type SlotFile = { id: string; slot: number };

/** A purge that cannot reach the parts of a file. It keeps the file, or its parts would stay for good. */
class StoreMissingError extends Error {
  readonly code: InternalCode = 'blob_store_missing';
}

/** Has the job take its next step in the next run: its time stays, so no other group gets before it. */
const next = ({ due_at: dueAt }: LeasedJob, payload: string | null = null): JobResult => ({
  r: 'again',
  dueAt,
  payload,
});

/**
 * The parts of a group that go by its key, the ones that depend on others first. purgeLeft counts each of
 * them under the name of its table: one that it leaves out would never go.
 */
export const CHILDREN = [
  ['guest_grants', HOT_STATEMENTS.dropGrants],
  ['entities', HOT_STATEMENTS.dropEntities],
  ['ops', HOT_STATEMENTS.dropOps],
  ['seats', HOT_STATEMENTS.dropSeats],
  ['files', HOT_STATEMENTS.dropFiles],
] as const;

/** The tables that may name a group without a key that starts with it, how it is found and how it goes. */
export const MENTIONS = [
  ['contact_seats', SWEEP_STATEMENTS.contactSeatsNaming, HOT_STATEMENTS.dropContactSeats],
  ['invites', SWEEP_STATEMENTS.invitesNaming, HOT_STATEMENTS.dropInvites],
] as const;

/**
 * Marks the group, which takes it from everybody at once, and tells the accounts that had a name there.
 * The guard refuses all of it when anything happened to the group since it was read.
 */
async function start(run: Run, g: string, head: number, job: LeasedJob): Promise<Step> {
  const { deps, now } = run;
  const seats = await deps.db.all<{ account_id: string | null; status: string }>(
    HOT_STATEMENTS.seatsOfGroup,
    g,
  );
  const accounts = seats.flatMap(({ account_id: a, status }) =>
    a !== null && status === 'active' ? [a] : [],
  );
  const events = JSON.stringify(
    [...new Set(accounts)].map((a) => ({
      a,
      k: 1,
      kind: 'group.purged',
      device_id: null,
      payload: JSON.stringify({ g }),
      created_at: now,
    })),
  );
  return {
    result: next(job),
    writes: [
      { sql: HOT_STATEMENTS.guardPurgeStart, params: [g, head, now] },
      { sql: HOT_STATEMENTS.startPurge, params: [g, now] },
      { sql: HOT_STATEMENTS.insertEvents, params: [events] },
      { sql: HOT_STATEMENTS.bumpEventSeq, params: [events] },
      { sql: HOT_STATEMENTS.clearOrphanPush, params: [JSON.stringify([g])] },
    ],
  };
}

/**
 * Deletes the parts of some files, then their rows. In this order a step that dies in between finds the
 * files again; deleting parts that are gone does nothing.
 *
 * @throws {StoreMissingError} When there is no database for the slot of a file; no part was deleted then.
 */
async function dropParts(
  run: Run,
  g: string,
  files: readonly SlotFile[],
  job: LeasedJob,
): Promise<Step> {
  const slots = [...new Set(files.map(({ slot }) => slot))].slice(0, SLOTS_PER_STEP);
  const stores = slots.map((slot) => {
    const store = run.deps.blobs(slot);
    if (store === null) throw new StoreMissingError();
    return { store, ids: files.filter((file) => file.slot === slot).map(({ id }) => id) };
  });
  let parts = 0;
  for (const { store, ids } of stores) {
    run.budget.takeFetch();
    parts += await store.remove(g, ids);
  }
  const gone = stores.flatMap(({ ids }) => ids);
  run.count('purge_rows', parts + gone.length);
  return {
    result: next(job),
    writes: [{ sql: HOT_STATEMENTS.dropFilesByIds, params: [g, JSON.stringify(gone)] }],
  };
}

/** Deletes the next rows that belong to the group; null when none is left. */
async function dropChildren(run: Run, g: string, job: LeasedJob): Promise<Step | null> {
  const left = await run.deps.db.first<Record<(typeof CHILDREN)[number][0], number>>(
    HOT_STATEMENTS.purgeLeft,
    g,
    ROWS_PER_TABLE,
  );
  let room = ROWS_PER_STEP;
  // A phone may have asked for notices since the first step; without its grant nothing would find it.
  const writes: Stmt[] = [{ sql: HOT_STATEMENTS.clearOrphanPush, params: [JSON.stringify([g])] }];
  for (const [table, sql] of CHILDREN) {
    const rows = Math.min(left?.[table] ?? 0, room);
    if (rows === 0) continue;
    room -= rows;
    writes.push({ sql, params: [g, rows] });
  }
  if (room === ROWS_PER_STEP) return null;
  run.count('purge_rows', ROWS_PER_STEP - room);
  return { result: next(job), writes };
}

/** A row of groupMentions. */
type Named = { counters: number; jobs: number; buckets: string; ids: string };

/** Goes through all that may still name the group, and deletes its own row after the last of it. */
async function dropMentions(run: Run, g: string, job: LeasedJob): Promise<Step> {
  let place = JSON.parse(job.payload ?? 'null') as Place | null;
  const writes: Stmt[] = [];
  // The job's own row must stay: it goes with the group, or carries on.
  const named = await run.deps.db.first<Named>(HOT_STATEMENTS.groupMentions, g, COUNTERS, job.id);
  const { counters = 0, jobs = 0, buckets = '[]', ids = '[]' } = named ?? {};
  if (counters > 0) writes.push({ sql: HOT_STATEMENTS.dropCounters, params: [buckets] });
  if (jobs > 0) writes.push({ sql: HOT_STATEMENTS.deleteJobs, params: [ids] });
  let hits = counters + jobs;
  if (Math.max(counters, jobs) === MENTIONS_AT_ONCE) {
    run.count('purge_rows', hits);
    return { result: next(job, job.payload), writes };
  }
  for (let pages = 0; pages < PAGES_PER_STEP && hits < ENOUGH_HITS; pages += 1) {
    const { table, after }: Place = place ?? { table: 0, after: START };
    const [, find, drop] = MENTIONS[table] ?? [];
    if (find === undefined || drop === undefined) break;
    const page = await run.deps.db.first<SweepPage>(find, after, g);
    if (page !== null && page.found > 0) {
      hits += page.found;
      writes.push({ sql: drop, params: [page.hits] });
    }
    const last = page?.last ?? null;
    place = last === null ? { table: table + 1, after: START } : { table, after: last };
  }
  run.count('purge_rows', hits);
  if ((place?.table ?? 0) < MENTIONS.length)
    return { result: next(job, JSON.stringify(place)), writes };
  run.count('purge_rows', 1);
  writes.push(
    { sql: HOT_STATEMENTS.dropRefoldCursor, params: [g] },
    { sql: HOT_STATEMENTS.dropGroup, params: [g] },
  );
  return { result: { r: 'done' }, writes };
}

/**
 * Erases a group 90 days after it was deleted, one step a run. The first step marks it, and from then
 * on nobody can reach it or bring it back. What is left is read anew in each step, so a step that is lost
 * or done twice changes nothing: the job, or another one for the group, goes on until the group is gone.
 */
export const purgeGroup: JobDef = {
  kind: 'purge_group',
  heavy: true,
  // It leaves room for the notices of the same run, or a busy server would never erase anything.
  worst: { queries: 18, written: 1_600 },
  pausable: true,
  run: async (job, run) => {
    const { db } = run.deps;
    const done: Step = { result: { r: 'done' }, writes: [] };
    const g = job.group_id;
    const group = g === null ? null : await db.first<GroupRow>(HOT_STATEMENTS.groupHead, g);
    if (g === null || group === null) return done;
    if (group.purging_at === null) {
      const { deleted_at: deletedAt, purge_after: after } = group;
      if (deletedAt === null || after === null) return done;
      if (after > run.now)
        return { result: { r: 'again', dueAt: after, payload: null }, writes: [] };
      return start(run, g, group.head_seq, job);
    }
    const files = await db.all<SlotFile>(HOT_STATEMENTS.filesInSlots, g, FILES_PER_STEP);
    const { result, writes } =
      files.length > 0
        ? await dropParts(run, g, files, job)
        : ((await dropChildren(run, g, job)) ?? (await dropMentions(run, g, job)));
    return { result, writes: [{ sql: HOT_STATEMENTS.guardPurging, params: [g] }, ...writes] };
  },
  // It is never given up: what a group deleted by its members held must go.
  last: ({ id, kind, group_id }, _code, { now }) => {
    const job = { id, kind, due_at: now + DAY_MS, group_id, payload: null, created_at: now };
    return Promise.resolve([{ sql: HOT_STATEMENTS.upsertJobs, params: [JSON.stringify([job])] }]);
  },
};
