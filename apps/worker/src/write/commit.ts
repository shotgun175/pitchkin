import { HOT_STATEMENTS } from '@pitchkin/db';
import { DbError } from '../db/errors';
import type { Db, Param, Stmt } from '../ports/db';
import type { NewOp, WriteSet } from './types';

/** The most bytes of ops in one statement, well under the 2,000,000 that D1 takes in one value. */
const MAX_OPS_BYTES = 1_500_000;

/** A statement over a list, or nothing when the list is empty. */
function over(sql: string, list: readonly unknown[], ...params: Param[]): Stmt[] {
  return list.length === 0 ? [] : [{ sql, params: [JSON.stringify(list), ...params] }];
}

/** Parts ops, in order, into lists whose JSON fits one statement each. */
function chunksOf(ops: readonly NewOp[]): NewOp[][] {
  const encoder = new TextEncoder();
  const chunks: NewOp[][] = [];
  let room = 0;
  for (const op of ops) {
    // One byte more for the comma or the bracket before it, and one is left for the last bracket.
    const bytes = encoder.encode(JSON.stringify(op)).byteLength + 1;
    if (chunks.length === 0 || bytes > room) {
      chunks.push([]);
      room = MAX_OPS_BYTES - 1;
    }
    chunks.at(-1)?.push(op);
    room -= bytes;
  }
  return chunks;
}

/** The statements of a write, in the order the design fixes: the guards before anything they protect. */
function statementsOf(now: number, w: WriteSet): Stmt[] {
  const H = HOT_STATEMENTS;
  const made = <T extends object>(list: readonly T[]): object[] =>
    list.map((item) => ({ ...item, created_at: now }));
  const changed = <T extends object>(list: readonly T[]): object[] =>
    list.map((item) => ({ ...item, updated_at: now }));
  const events = made(w.events);
  const { deviceOps } = w;
  return [
    ...w.first,
    ...over(H.guardHeads, w.heads),
    ...over(H.guardRevs, w.revs),
    ...over(H.guardSeatRevs, w.seatRevs),
    ...over(H.insertGroups, made(w.groups)),
    ...chunksOf(w.ops).flatMap((ops) => over(H.insertOps, ops)),
    ...over(H.rewriteOps, w.rewrites, now),
    ...over(H.insertEntities, changed(w.entityInserts)),
    ...over(H.updateEntities, changed(w.entityUpdates)),
    ...over(H.insertSeats, made(w.seatInserts)),
    ...over(H.updateSeats, w.seatUpdates),
    ...over(H.upsertJobs, made(w.jobsUp)),
    ...over(H.deleteJobs, w.jobsDel),
    ...(deviceOps === null || deviceOps.n === 0
      ? []
      : [{ sql: H.takeOps, params: [deviceOps.id, deviceOps.day, deviceOps.n] }]),
    // The numbers of the events are counted from the account's last one, so that moves after them.
    ...over(H.insertEvents, events),
    ...over(H.bumpEventSeq, events),
    ...over(H.updateGroups, w.groupsAfter),
    ...over(H.endGrants, w.endGrants),
    ...over(H.clearOrphanPush, w.endGrants),
    ...w.last,
  ];
}

/**
 * Commits a write in one batch: all of it lands, or nothing does.
 *
 * @returns 'stale' when a group, an entity or a seat is no longer what the write was planned on, or a
 *   key it adds exists already. The caller reads again and plans anew.
 * @throws {DbError} On every other failure.
 */
export async function commitWrites(db: Db, now: number, w: WriteSet): Promise<'ok' | 'stale'> {
  const statements = statementsOf(now, w);
  if (statements.length === 0) return 'ok';
  try {
    await db.batch(statements);
    return 'ok';
  } catch (error) {
    if (error instanceof DbError && (error.kind === 'guard' || error.kind === 'unique'))
      return 'stale';
    throw error;
  }
}
