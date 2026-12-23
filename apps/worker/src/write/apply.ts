import type { OpResult, PhoneOp } from '@pitchkin/engine';
import { readMemberships, type Membership } from '../mw/member';
import type { Ctx } from '../route';
import { commitWrites, type Committed } from './commit';
import { InternalError } from './internal';
import { omit } from './omit';
import { planOps } from './plan';
import { readInput } from './read';
import type { GroupAfter, WriteSet } from './types';

/** The queries a request keeps back: what a sync reads after its ops, and what planning anew may add. */
const KEPT_QUERIES = 8;

/** What became of the ops of a request. */
export type Applied = {
  results: OpResult[];
  /** The groups it wrote to, as they are now. */
  heads: Map<string, GroupAfter>;
  /** The groups it made, now or when the same request came before. */
  created: string[];
  /** The caller's groups after it. */
  members: Membership[];
};

/** Plans the ops on what the ledger holds now and commits what comes of it. */
async function attempt(
  ctx: Ctx,
  members: readonly Membership[],
  ops: readonly PhoneOp[],
): Promise<{ results: OpResult[]; writes: WriteSet; committed: Committed }> {
  const plan = planOps(await readInput(ctx, members, ops));
  return { ...plan, committed: await commitWrites(ctx.deps.db, ctx.now, plan.writes) };
}

/** Says whether an op was written by this request. */
const isNew = (result: OpResult): boolean => result.status === 200 && !('replay' in result);

/** The caller's groups after a write, with those it made and without those it ended their own place in. */
function membersAfter(
  members: readonly Membership[],
  { groups, seatInserts, endGrants }: WriteSet,
  heads: ReadonlyMap<string, GroupAfter>,
): Membership[] {
  const after = (head: GroupAfter) => omit(head, 'g', 'last_activity_at');
  const ended = ({ g, via }: Membership): boolean => via === 'guest' && endGrants.includes(g);
  const changed = members
    .filter((member) => !ended(member))
    .map((member) => {
      const head = heads.get(member.g);
      return head ? { ...member, row: { ...member.row, ...after(head) } } : member;
    });
  const made = groups.flatMap(({ g, kind }): Membership[] => {
    const head = heads.get(g);
    const seat = seatInserts.find((row) => row.group_id === g && row.account_id !== null);
    if (head === undefined || seat === undefined) return [];
    const place = { seat_id: seat.id, via: 'account' as const };
    const row = { id: g, kind, epoch: 1, bulk_job: null, ...after(head), ...place };
    return [{ g, seatId: seat.id, via: 'account', row }];
  });
  return [...changed, ...made];
}

/**
 * Applies the ops of a phone in one commit. When another phone wrote to one of the groups in between,
 * it reads and plans everything once more; when that happens again, whatever would have been written is
 * told to come back, and the log says what refused it.
 *
 * @param members - The caller's groups, read before anything else.
 */
export async function applyOps(
  ctx: Ctx,
  members: Membership[],
  ops: readonly PhoneOp[],
): Promise<Applied> {
  if (ops.length === 0) return { results: [], heads: new Map(), created: [], members };
  const { db } = ctx.deps;
  const before = db.left;
  let latest = members;
  let done = await attempt(ctx, latest, ops);
  // The memberships are read again as well.
  const again = before - db.left + 1;
  if (done.committed !== 'ok' && db.left >= again + KEPT_QUERIES) {
    latest = await readMemberships(ctx);
    done = await attempt(ctx, latest, ops);
  }
  const { results, writes, committed } = done;
  const createdIn = (list: readonly OpResult[]): string[] =>
    ops.filter((op, i) => op.k === 'group.create' && list[i]?.status === 200).map(({ g }) => g);
  if (committed !== 'ok') {
    ctx.wait(Promise.reject(new InternalError(`stale_${committed}`)));
    const busy = results.map((result): OpResult =>
      isNew(result) ? { id: result.id, status: 409, code: 'busy' } : result,
    );
    return { results: busy, heads: new Map(), created: createdIn(busy), members: latest };
  }
  if (writes.ops.length > 0) ctx.count('ops', writes.ops.length);
  if (writes.groups.length > 0) ctx.count('groups', writes.groups.length);
  const heads = new Map(writes.groupsAfter.map((after) => [after.g, after]));
  return {
    results,
    heads,
    created: createdIn(results),
    members: membersAfter(latest, writes, heads),
  };
}
