import { HOT_STATEMENTS, type InviteCheckRow } from '@pitchkin/db';
import { requireCap } from '../limits';
import { fail } from '../mw/problem';
import { fromB64url } from '../ports/b64';
import type { Ctx } from '../route';
import { sameBytes, sha256 } from './keys';

/** The id in the link that starts an environment. */
export const OWNER = 'owner';
/** The meta rows about the owner: the hash of the link's secret, when it ends, and the account it made. */
const OWNER_HASH = 'owner_invite_hash';
const OWNER_UNTIL = 'owner_invite_until';
export const OWNER_DONE = 'owner_setup_done';

/** What an invite is worth to whoever holds its secret; the owner's has no row. */
export type InviteCheck =
  | {
      state: 'valid' | 'expired' | 'used' | 'revoked';
      id: string;
      owner: boolean;
      row: InviteCheckRow | null;
    }
  | { state: 'unknown' };
/** An invite that can be used now. */
export type GoodInvite = Exclude<InviteCheck, { state: 'unknown' }>;

/** What a secret is compared with when there is no invite, so that both take the same time. */
const DUMMY = new Uint8Array(32);

/** The state of an invite. One that was used says so for good. */
function stateOf(row: InviteCheckRow, now: number): GoodInvite['state'] {
  if (row.used_at !== null) return 'used';
  if (row.revoked_at !== null || row.creator_status !== 'active') return 'revoked';
  return row.expires_at <= now ? 'expired' : 'valid';
}

/** The hash of the owner's link, until its hour is over or the owner exists. */
async function ownerHash({ deps, now }: Ctx): Promise<Uint8Array | null> {
  const keys = JSON.stringify([OWNER_HASH, OWNER_UNTIL, OWNER_DONE]);
  const rows = await deps.db.all<{ key: string; value: string }>(HOT_STATEMENTS.metaRead, keys);
  const meta = new Map(rows.map(({ key, value }) => [key, value]));
  const hash = meta.get(OWNER_HASH);
  // Without a time, or with one that is no number, it is over.
  const live = now < Number(meta.get(OWNER_UNTIL) ?? 0);
  return hash === undefined || !live || meta.has(OWNER_DONE) ? null : fromB64url(hash);
}

/** Finds out what an invite is worth. An unknown id and a wrong secret look the same. */
export async function checkInvite(ctx: Ctx, id: string, secret: string): Promise<InviteCheck> {
  const { deps, now } = ctx;
  const owner = id === OWNER;
  const row = owner ? null : await deps.db.first<InviteCheckRow>(HOT_STATEMENTS.inviteById, id);
  // D1 gives a blob as an array of numbers.
  const stored = owner ? await ownerHash(ctx) : row && new Uint8Array(row.secret_hash);
  const same = sameBytes(await sha256(secret), stored ?? DUMMY);
  if (stored === null || !same) return { state: 'unknown' };
  return { state: row === null ? 'valid' : stateOf(row, now), id, owner, row };
}

/** Ends the request because of an invite nobody made, and counts it for a phone that has a session. */
export async function refuseInvite(ctx: Ctx): Promise<never> {
  if (ctx.session !== null) await requireCap(ctx, 'invite_fail', ctx.session.deviceId);
  return fail('invite_invalid');
}

/** The invite of a sign-up, which must be good now. */
export async function requireInvite(
  ctx: Ctx,
  invite: { id: string; secret: string } | undefined,
): Promise<GoodInvite> {
  if (invite === undefined) return fail('invite_invalid');
  const check = await checkInvite(ctx, invite.id, invite.secret);
  if (check.state === 'unknown') return refuseInvite(ctx);
  if (check.state !== 'valid') return fail('invite_invalid');
  // Taking over the name an invite is bound to is not built yet.
  if (check.row?.seat_id != null) fail('rejected', { details: { reason: 'kind_not_supported' } });
  return check;
}
