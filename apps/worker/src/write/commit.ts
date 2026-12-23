import { HOT_STATEMENTS } from '@pitchkin/db';
import { DbError } from '../db/errors';
import type { Db, Param, Stmt } from '../ports/db';
import { InternalError } from './internal';
import type { WriteSet } from './types';

/** The most bytes of a list in one statement, well under the 2,000,000 that D1 takes in one value. */
const MAX_LIST_BYTES = 1_500_000;

/** The JSON of a list, in order, in as many parts as it takes to fit one statement each. */
function partsOf(list: readonly unknown[]): string[] {
  const encoder = new TextEncoder();
  const parts: string[][] = [];
  let room = 0;
  for (const item of list) {
    const json = JSON.stringify(item);
    // One byte more for the comma or the bracket before it, and one is left for the last bracket.
    const bytes = encoder.encode(json).byteLength + 1;
    if (parts.length === 0 || bytes > room) {
      parts.push([]);
      room = MAX_LIST_BYTES - 1;
    }
    parts.at(-1)?.push(json);
    room -= bytes;
  }
  return parts.map((part) => `[${part.join(',')}]`);
}

/** The statements over a list: one, or more when it is long, or none when it is empty. */
function over(sql: string, list: readonly unknown[], ...params: Param[]): Stmt[] {
  return partsOf(list).map((json) => ({ sql, params: [json, ...params] }));
}

/**
 * Refuses a write that touches a group which no guard of its own protects: it could land on a group
 * that is being erased, or over the work of somebody else.
 */
function requireGuards(w: WriteSet): void {
  const guarded = new Set([...w.heads, ...w.groups].map(({ g }) => g));
  const touched = [
    ...[...w.ops, ...w.groupsAfter, ...w.rewrites].map(({ g }) => g),
    ...[...w.entityInserts, ...w.entityUpdates].map(({ group_id }) => group_id),
    ...[...w.seatInserts, ...w.seatUpdates].map(({ group_id }) => group_id),
    ...w.endGrants,
  ];
  if (!touched.every((g) => guarded.has(g))) throw new InternalError('unguarded_write');
}

/** The statements of a write, in the order the design fixes: the guards before anything they protect. */
function statementsOf(now: number, w: WriteSet): Stmt[] {
  const H = HOT_STATEMENTS;
  const made = <T extends object>(list: readonly T[]): object[] =>
    list.map((item) => ({ ...item, created_at: now }));
  const changed = <T extends object>(list: readonly T[]): object[] =>
    list.map((item) => ({ ...item, updated_at: now }));
  const { deviceOps } = w;
  return [
    ...w.first,
    ...over(H.guardHeads, w.heads),
    ...over(H.guardRevs, w.revs),
    ...over(H.guardSeatRevs, w.seatRevs),
    ...over(
      H.guardNewGroups,
      w.groups.map(({ g }) => g),
    ),
    ...over(H.insertGroups, made(w.groups)),
    ...over(H.insertOps, w.ops),
    ...over(H.rewriteOps, w.rewrites, now),
    ...over(H.insertEntities, changed(w.entityInserts)),
    ...over(H.updateEntities, changed(w.entityUpdates)),
    ...over(H.insertSeats, made(w.seatInserts)),
    ...over(H.updateSeats, w.seatUpdates),
    // In this order a group that is restored and deleted again in one write keeps the job that erases it.
    ...over(H.deleteJobs, w.jobsDel),
    ...over(H.upsertJobs, made(w.jobsUp)),
    ...(deviceOps === null || deviceOps.n === 0
      ? []
      : [{ sql: H.takeOps, params: [deviceOps.id, deviceOps.day, deviceOps.n, deviceOps.bytes] }]),
    // The numbers of the events are counted from the account's last one, so that moves after all of
    // them, in one statement: a second would count the first one's events again.
    ...over(H.insertEvents, made(w.events)),
    ...over(
      H.bumpEventSeq,
      w.events.map(({ a, k }) => ({ a, k })),
    ),
    ...over(H.updateGroups, w.groupsAfter),
    ...over(H.endGrants, w.endGrants),
    ...over(H.clearOrphanPush, w.endGrants),
    ...w.last,
  ];
}

/**
 * What became of a write. It is stale, and wrote nothing, when a guard found a group, an entity or a
 * seat changed since the write was planned, or when a key it adds exists already.
 */
export type Committed = 'ok' | 'guard' | 'unique';

/**
 * Commits a write in one batch: all of it lands, or nothing does. After anything but 'ok' the caller
 * reads again and plans anew.
 *
 * @throws {InternalError} When a group it touches has no guard; nothing was sent then.
 * @throws {DbError} On every other failure.
 */
export async function commitWrites(db: Db, now: number, w: WriteSet): Promise<Committed> {
  requireGuards(w);
  const statements = statementsOf(now, w);
  if (statements.length === 0) return 'ok';
  try {
    await db.batch(statements);
    return 'ok';
  } catch (error) {
    if (error instanceof DbError && (error.kind === 'guard' || error.kind === 'unique'))
      return error.kind;
    throw error;
  }
}
