import { HOT_STATEMENTS, type SessionRow } from '@pitchkin/db';
import { utcDay } from '../day';
import type { Ctx } from '../route';
import { readSessionCookie } from './cookies';
import { sameBytes, sha256 } from './keys';

/** A device that is signed in, and its account when it has one. */
export type Session = {
  deviceId: string;
  kind: 'account' | 'guest';
  accountId: string | null;
  role: 'member' | 'owner' | null;
  /** The epoch of the account in which it signed in; null for a guest. */
  epoch: number | null;
  /** When the person last proved who they are on this device. */
  authAt: number | null;
  label: string | null;
  locale: string | null;
  lastSeenAt: number;
  accountRev: number | null;
  eventSeq: number | null;
  subscriptionEndpoint: string | null;
  opsToday: number;
  /** The bytes those changes stored. */
  bytesToday: number;
  rowsToday: number;
  /** The value of its cookie. It holds the secret: send it back to the device and nowhere else. */
  cookieValue: string;
};

/** What the cookie of a request is worth: a session, a reason why not, or no cookie at all. */
export type SessionCheck =
  | { ok: true; session: Session }
  | { ok: false; code: 'signed_out' | 'device_revoked' }
  /** Not a cookie this Worker knows, or no longer: a sign-in may have replaced it a moment ago. */
  | { ok: false; code: 'signed_out'; unknown: true }
  | { ok: false; code: 'none' };

/** The answer for an id that has no row and for a secret that is not its own; the two look the same. */
const UNKNOWN: SessionCheck = { ok: false, code: 'signed_out', unknown: true };

/** Says whether a device's session is over, apart from having been revoked. */
function isOver(row: SessionRow, now: number): boolean {
  if (row.expires_at <= now) return true;
  if (row.kind === 'guest') return false;
  return row.status !== 'active' || row.session_epoch !== row.account_epoch;
}

/** Reads the session of a request. Only whoever holds the secret learns that a device was revoked. */
export async function readSession(ctx: Ctx): Promise<SessionCheck> {
  const { deps, now } = ctx;
  const cookie = readSessionCookie(deps.env, ctx.req);
  if (cookie === null) return { ok: false, code: 'none' };
  if (cookie === 'malformed') return { ok: false, code: 'signed_out' };
  const [row] = await deps.db.all<SessionRow>(HOT_STATEMENTS.sessionRead, cookie.id);
  if (row === undefined) return UNKNOWN;
  // D1 gives a blob as an array of numbers.
  const stored = new Uint8Array(row.secret_hash);
  if (!sameBytes(await sha256(cookie.secret), stored)) return UNKNOWN;
  if (row.revoked_at !== null) return { ok: false, code: 'device_revoked' };
  if (isOver(row, now)) return { ok: false, code: 'signed_out' };
  const account = row.kind !== 'guest';
  const today = utcDay(now);
  return {
    ok: true,
    session: {
      deviceId: row.id,
      kind: account ? 'account' : 'guest',
      accountId: account ? row.account_id : null,
      role: account ? (row.role === 'owner' ? 'owner' : 'member') : null,
      epoch: account ? row.session_epoch : null,
      authAt: row.auth_at,
      label: row.label,
      locale: row.locale,
      lastSeenAt: row.last_seen_at,
      accountRev: account ? row.account_rev : null,
      eventSeq: account ? row.event_seq : null,
      subscriptionEndpoint: row.push_endpoint,
      opsToday: row.ops_day === today ? row.ops_n : 0,
      bytesToday: row.ops_day === today ? row.ops_bytes : 0,
      rowsToday: row.rows_day === today ? row.rows_n : 0,
      cookieValue: `${cookie.id}.${cookie.secret}`,
    },
  };
}
