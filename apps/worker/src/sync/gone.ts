import { HOT_STATEMENTS, type GoneRow } from '@pitchkin/db';
import type { GoneReason, SyncReply } from '@pitchkin/engine';
import type { Session } from '../auth/session';
import { GONE_GROUPS, hasReadAll, SLOW_GONE_GROUPS } from '../limits';
import type { Ctx } from '../route';

/** Why a group is no longer the caller's, or null when it is theirs again by now. */
function reasonOf(row: GoneRow): GoneReason | null {
  const { own_status, seat_id } = row;
  if (row.link_epoch === null || row.purging_at !== null)
    // Only somebody who had a place there learns that the group is gone.
    return seat_id !== null || own_status !== null ? 'purged' : 'unknown';
  if (own_status !== null) return own_status === 'active' ? null : 'removed';
  if (seat_id === null) return 'unknown';
  if (row.revoked_at !== null) return 'signed_out';
  if (row.seat_account !== null) return 'claimed';
  if (row.seat_status !== 'active') return 'removed';
  return row.grant_epoch === row.link_epoch ? null : 'link_reset';
}

/**
 * Says of each group that the phone holds and the caller is not in why that is. The phone then drops its
 * copy, so a group that came back in the meantime is left out and arrives with the next sync.
 *
 * Only the first of them are looked at. The others get no answer, which a phone takes for nothing: it
 * keeps them and asks again in its next round, when those it heard of are no longer on its list.
 */
export async function goneFor(ctx: Ctx, groups: readonly string[]): Promise<SyncReply['gone']> {
  if (groups.length === 0) return [];
  const { deviceId, accountId } = ctx.session as Session;
  const asked = groups.slice(0, hasReadAll(ctx) ? SLOW_GONE_GROUPS : GONE_GROUPS);
  const rows = await ctx.deps.db.all<GoneRow>(
    HOT_STATEMENTS.goneReasons,
    JSON.stringify(asked),
    deviceId,
    accountId,
  );
  return rows.flatMap((row) => {
    const why = reasonOf(row);
    return why === null ? [] : [{ g: row.group_id, why }];
  });
}
