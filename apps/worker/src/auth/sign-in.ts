import { HOT_STATEMENTS } from '@pitchkin/db';
import type { AccountEventKind, SessionReply } from '@pitchkin/engine';
import { checkLevel, loadSession } from '../mw/level';
import { fail, reply } from '../mw/problem';
import type { Param, Stmt } from '../ports/db';
import { errorLine } from '../ports/logger';
import type { AuthLevel, Ctx } from '../route';
import { commitWrites } from '../write/commit';
import { InternalError } from '../write/internal';
import { emptyWriteSet, type WriteSet } from '../write/types';
import { SESSION_SECONDS, sessionCookie } from './cookies';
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

/** The event that the other devices are told of, by its place in the write: the gravest one. */
function alarming(m: Mint, events: WriteSet['events']): number {
  if (m.bumpEpoch !== undefined) return events.findIndex(({ kind }) => kind === 'password.changed');
  if (m.how === 'code') return events.findIndex(({ kind }) => kind === 'code.used');
  return events.length - 1;
}

/**
 * Queues the notice for the other devices of an account about its event of number seq. With their
 * subscriptions copied into it, it still reaches devices that the same write signs out.
 */
export function queueAlert(
  ctx: Ctx,
  a: { accountId: string; deviceId: string; seq: number; kind: string; label: string },
  copy = false,
): Stmt {
  return stmt(
    HOT_STATEMENTS.queueAlert,
    a.accountId,
    `alert:${a.accountId}:${a.seq}`,
    JSON.stringify({ e: a.kind, l: a.label }),
    a.deviceId,
    ctx.now,
    copy ? 1 : 0,
  );
}

/**
 * Signs the device of a request in to an account, in one batch, and gives it a new cookie. A phone
 * without a live session becomes a new device; a guest's becomes one of the account and keeps its
 * places; one of the same account stays the same device. The old secret is dead in every case. 'stale'
 * when the account or the device changed since the caller read them; then nothing was written.
 */
export async function mintAccountSession(ctx: Ctx, m: Mint): Promise<'ok' | 'stale'> {
  const { deps, now, session } = ctx;
  requireNoOther(ctx, m.accountId);
  const H = HOT_STATEMENTS;
  const known = session !== null;
  const made = known
    ? { id: session.deviceId, ...(await newSecret(deps.rng)) }
    : await newDevice(deps.rng);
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

  // A device that is signed in already and proves the same person again alarms nobody.
  const again = session?.accountId === accountId && !bumpEpoch && m.how !== 'code';
  const at = alarming(m, events);
  const alert = {
    accountId,
    deviceId: made.id,
    seq: m.eventSeq + at + 1,
    kind: events[at]?.kind ?? 'device.signin',
    label,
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
  const guard = known
    ? await guardSession(session, session.kind === 'account' ? m.epoch : null)
    : null;
  const old = guard?.params[1] ?? null;

  const committed = await commitWrites(deps.db, now, {
    ...emptyWriteSet(),
    events: [...events, ...(m.others ?? [])],
    first: [
      stmt(H.guardEventSeq, accountId, m.eventSeq),
      ...(guard ? [guard] : []),
      ...(m.first ?? []),
      // Before the epoch moves on: the notice looks for the devices of the old one.
      ...(again ? [] : [queueAlert(ctx, alert, bumpEpoch !== undefined || m.how === 'code')]),
    ],
    last: [
      ...(bumpEpoch
        ? [
            stmt(H.bumpAccountEpoch, accountId, bumpEpoch.pwUpdatedAt, now),
            stmt(H.clearAccountPush, accountId, made.id),
          ]
        : []),
      known
        ? stmt(H.adoptDevice, row, made.hash, old)
        : stmt(H.insertAccountDevice, row, made.hash),
      ...(m.last ?? []),
    ],
  });
  if (committed !== 'ok') return 'stale';
  ctx.setCookies.push(sessionCookie(deps.env, made.id, made.secret));
  return 'ok';
}

/** The answer to a sign-in. */
export const sessionReply = (id: string, name: string): SessionReply => ({
  account: { id, name },
  fresh: true,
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
    const outcome = await mintAccountSession(ctx, mint);
    return outcome === 'ok' ? { done: sessionReply(mint.accountId, name) } : outcome;
  });
  return reply(ctx, session);
}
