import { HOT_STATEMENTS, type DeviceRow } from '@pitchkin/db';
import type { AccountEventKind, Me, SessionReply } from '@pitchkin/engine';
import { checkLevel, loadSession } from '../mw/level';
import { fail, reply } from '../mw/problem';
import type { Param, Stmt } from '../ports/db';
import { errorLine } from '../ports/logger';
import type { AuthLevel, Ctx } from '../route';
import { commitWrites } from '../write/commit';
import { InternalError } from '../write/internal';
import { emptyWriteSet, type WriteSet } from '../write/types';
import { alertMode, type AlertKind } from './alert-kinds';
import { meOf } from './alias';
import { readSessionCookie, SESSION_SECONDS, sessionCookie } from './cookies';
import { sha256 } from './keys';
import { newDevice, newSecret } from './mint';
import type { Session } from './session';

/** A sign-in that is about to be stored. */
export type Mint = {
  accountId: string;
  /** The last event and the epoch of the account when this was planned. Neither may have moved since. */
  eventSeq: number;
  epoch: number;
  how: 'passkey' | 'password' | 'code';
  /** Whether the person proved who they are just now, which sensitive steps ask for. */
  fresh: boolean;
  /** When the passkey was made, for the notice about the sign-in. */
  passkeyCreatedAt?: number;
  label: string;
  locale: string;
  /** Ends every other session of the account, because its password is a new one. */
  bumpEpoch?: { how: 'app' | 'reset'; pwUpdatedAt: number };
  /** Statements of the caller's own: guards and rows before the sign-in, and what follows it. */
  first?: Stmt[];
  last?: Stmt[];
  /** The caller's events, which come before the sign-in's own; without a device they get this one. */
  events?: ReturnType<typeof event>[];
  /** Events of other accounts, one for each at most. */
  others?: WriteSet['events'];
};

/** An event about an account, whose number and device the write fills in. */
export const event = (
  kind: AccountEventKind,
  payload: object | null,
): Pick<WriteSet['events'][number], 'kind' | 'device_id' | 'payload'> => ({
  kind,
  device_id: null,
  payload: payload === null ? null : JSON.stringify(payload),
});

/** A statement and its values. */
export const stmt = (sql: string, ...params: Param[]): Stmt => ({ sql, params });

/** Refuses a write planned on a session whose device was signed out or signed in anew since. */
export async function guardSession(session: Session, epoch = session.epoch): Promise<Stmt> {
  const [, secret = ''] = session.cookieValue.split('.');
  return stmt(HOT_STATEMENTS.guardDevice, session.deviceId, await sha256(secret), epoch);
}

/** Ends the request when its device is signed in to another account: it signs out of that one first. */
export function requireNoOther({ session }: Ctx, accountId: string): void {
  if (session?.kind === 'account' && session.accountId !== accountId) fail('already_signed_in');
}

/** Ends the request when its device is signed in to any account, for what starts a new one. */
export function requireSignedOut({ session }: Ctx): void {
  if (session?.kind === 'account') fail('already_signed_in');
}

/** How long a phone may still sign in with the secret that its last sign-in replaced, in milliseconds. */
const UNANSWERED_MS = 600_000;

/** A device that a sign-in goes on with: the hashes of its secret and of the one the phone came with. */
type KnownDevice = { id: string; stored: Param; sent: Param; epoch: number | null };

/**
 * The device that a sign-in goes on with, or null for a new one. It is the device of the session, or the
 * one whose last sign-in the phone never heard of: a phone without a live session that still sends the
 * secret which that sign-in replaced, and that has just proven the same account again, keeps its place in
 * every group. The old secret is good for nothing else, and nothing else looks at it.
 */
async function knownDevice(ctx: Ctx, m: Mint): Promise<KnownDevice | null> {
  const { deps, now, session, req } = ctx;
  if (session !== null) {
    const [, secret = ''] = session.cookieValue.split('.');
    const hash = await sha256(secret);
    const epoch = session.kind === 'account' ? m.epoch : null;
    return { id: session.deviceId, stored: hash, sent: hash, epoch };
  }
  const cookie = readSessionCookie(deps.env, req);
  if (cookie === null || cookie === 'malformed') return null;
  const { id, secret } = cookie;
  const sent = await sha256(secret);
  const values = [id, sent, m.accountId, m.epoch, now - UNANSWERED_MS];
  const row = await deps.db.first<Pick<DeviceRow, 'secret_hash'>>(
    HOT_STATEMENTS.deviceByOldSecret,
    ...values,
  );
  // D1 gives a blob as an array of numbers.
  return row && { id, stored: new Uint8Array(row.secret_hash), sent, epoch: m.epoch };
}

/** The event that the other devices are told of, the gravest one, and its place in the write. */
function alarming(m: Mint, events: WriteSet['events']): { at: number; kind: AlertKind } {
  if (m.bumpEpoch === undefined && m.how !== 'code')
    return { at: events.length - 1, kind: 'device.signin' };
  const kind = m.bumpEpoch === undefined ? 'code.used' : 'password.changed';
  return { at: events.findIndex((each) => each.kind === kind), kind };
}

/**
 * Queues the notice for the other devices of an account about its event of number seq. Its kind says
 * where it stands among the alerts of the account. One of a kind that ends the other sessions holds the
 * subscriptions as they are before the write, so it still reaches the devices that the same write signs
 * out. With own the device behind it is told too, where it was told until then: a copy as well, since
 * whoever has the device now can change its subscription before the notice goes out.
 */
export function queueAlert(
  ctx: Pick<Ctx, 'now'>,
  a: {
    accountId: string;
    deviceId: string;
    seq: number;
    kind: AlertKind;
    label: string;
    own?: boolean;
  },
): Stmt {
  const { own = false } = a;
  return stmt(
    HOT_STATEMENTS.queueAlert,
    a.accountId,
    `alert:${a.accountId}:${a.seq}`,
    JSON.stringify({ e: a.kind, l: a.label }),
    own ? '' : a.deviceId,
    ctx.now,
    alertMode(a.kind, own),
  );
}

/**
 * Signs the device of a request in to an account, in one batch, and gives it a new cookie. A phone
 * without a live session becomes a new device, unless it never heard of its last sign-in; a guest's
 * becomes one of the account and keeps its places; one of the same account stays the same device. The old
 * secret opens nothing in any case. It gives who the phone is now. 'stale' when the account or the device
 * changed since the caller read them; then nothing was written.
 */
export async function mintAccountSession(ctx: Ctx, m: Mint): Promise<Me | 'stale'> {
  const { deps, now, session } = ctx;
  requireNoOther(ctx, m.accountId);
  const H = HOT_STATEMENTS;
  const known = await knownDevice(ctx, m);
  const made =
    known === null ? await newDevice(deps.rng) : { id: known.id, ...(await newSecret(deps.rng)) };
  const { accountId, bumpEpoch, label } = m;
  const signin = {
    m: m.how,
    f: m.fresh ? 1 : 0,
    ...(m.passkeyCreatedAt === undefined ? {} : { pa: m.passkeyCreatedAt }),
    l: label,
  };
  const events = [
    ...(bumpEpoch ? [event('password.changed', { how: bumpEpoch.how })] : []),
    ...(m.events ?? []),
    event('device.signin', signin),
  ].map((each, i) => ({ ...each, device_id: each.device_id ?? made.id, a: accountId, k: i + 1 }));

  // A device that is signed in already and proves the same person again alarms nobody. One that comes
  // without its session does, whatever the reason.
  const again = session?.accountId === accountId && !bumpEpoch && m.how !== 'code';
  const { at, kind } = alarming(m, events);
  const alert = {
    accountId,
    deviceId: made.id,
    seq: m.eventSeq + at + 1,
    kind,
    label,
    // A replaced secret may have been copied, and then the phone that is left out is the one to tell.
    own: known !== null && session === null,
  };
  const row = JSON.stringify({
    id: made.id,
    account: accountId,
    epoch: m.epoch + (bumpEpoch ? 1 : 0),
    auth: m.fresh ? now : null,
    label,
    locale: m.locale,
    now,
    expires: now + SESSION_SECONDS * 1_000,
  });

  const committed = await commitWrites(deps.db, now, {
    ...emptyWriteSet(),
    events: [...events, ...(m.others ?? [])],
    first: [
      stmt(H.guardEventSeq, accountId, m.eventSeq),
      ...(known ? [stmt(H.guardDevice, known.id, known.stored, known.epoch)] : []),
      ...(m.first ?? []),
      // Before the epoch moves on: the notice looks for the devices of the old one.
      ...(again ? [] : [queueAlert(ctx, alert)]),
    ],
    last: [
      ...(bumpEpoch
        ? [
            stmt(H.bumpAccountEpoch, accountId, bumpEpoch.pwUpdatedAt, now),
            stmt(H.clearOtherDevices, accountId, made.id),
          ]
        : []),
      known
        ? stmt(H.adoptDevice, row, made.hash, known.stored, known.sent)
        : stmt(H.insertAccountDevice, row, made.hash),
      ...(m.last ?? []),
    ],
  });
  if (committed !== 'ok') return 'stale';
  ctx.setCookies.push(sessionCookie(deps.env, made.id, made.secret));
  return meOf(made.id, accountId);
}

/** The answer to a sign-in. */
export const sessionReply = (id: string, name: string, me: Me): SessionReply => ({
  account: { id, name },
  fresh: true,
  me,
});

/**
 * Plans something on an account and stores it. When somebody else was faster, it reads the session and
 * plans once more; after that the phone is asked to try again. The level is checked again too, since
 * the session it was checked on may be over. A session that the request came with and that is gone puts the
 * phone off too: most likely another request of the same phone signed in a moment ago, and going on
 * without one would make a second device of it.
 */
export async function planTwice<T>(
  ctx: Ctx,
  level: AuthLevel,
  attempt: () => Promise<{ done: T } | 'stale'>,
): Promise<T> {
  const came = ctx.session;
  const first = await attempt();
  if (first !== 'stale') return first.done;
  await loadSession(ctx, level);
  if (came !== null && ctx.session === null) fail('busy');
  checkLevel(ctx, level);
  const second = await attempt();
  if (second !== 'stale') return second.done;
  ctx.deps.log.error(errorLine('', new InternalError('stale_account')));
  return fail('busy');
}

/** Signs in with what the plan says, as planTwice does, and answers with the account. */
export async function signInWith(
  ctx: Ctx,
  level: AuthLevel,
  plan: () => Promise<{ name: string; mint: Mint }>,
): Promise<Response> {
  const session = await planTwice(ctx, level, async () => {
    const { name, mint } = await plan();
    const me = await mintAccountSession(ctx, mint);
    return me === 'stale' ? me : { done: sessionReply(mint.accountId, name, me) };
  });
  return reply(ctx, session);
}
