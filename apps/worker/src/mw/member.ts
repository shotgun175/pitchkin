import { HOT_STATEMENTS, type MembershipRowDb } from '@pitchkin/db';
import type { Ctx } from '../route';

/** The caller's place in a group: the group, the name they are there, and what gives it to them. */
export type Membership = {
  g: string;
  seatId: string;
  via: 'account' | 'guest';
  row: MembershipRowDb;
};

/**
 * Reads the groups of the caller, or their place in one group: none without a session, and none in a
 * group they are not in, that does not exist or that is being erased. Where a device has a guest's place
 * and its account a name, the account's name counts.
 */
export async function readMemberships(ctx: Ctx, group?: string): Promise<Membership[]> {
  if (ctx.session === null) return [];
  const { db } = ctx.deps;
  const { deviceId, accountId } = ctx.session;
  const rows =
    group === undefined
      ? await db.all<MembershipRowDb>(HOT_STATEMENTS.membership, deviceId, accountId)
      : await db.all<MembershipRowDb>(HOT_STATEMENTS.membershipOne, deviceId, accountId, group);
  const claimed = new Set(rows.filter(({ via }) => via === 'account').map(({ id }) => id));
  return rows
    .filter(({ id, via }) => via === 'account' || !claimed.has(id))
    .map((row) => ({ g: row.id, seatId: row.seat_id, via: row.via, row }));
}
