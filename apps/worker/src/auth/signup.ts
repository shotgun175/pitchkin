import { HOT_STATEMENTS } from '@pitchkin/db';
import type { SignupReply } from '@pitchkin/engine';
import type { IdToken } from '../ports/id-token';
import type { NewPasskey } from '../ports/passkeys';
import type { Stmt } from '../ports/db';
import type { Ctx } from '../route';
import { OWNER_DONE, type GoodInvite } from './invite';
import { newCodes } from './recovery';
import { event, mintAccountSession, sessionReply, stmt } from './sign-in';

/** An account that is about to be made, with a login or with a passkey. */
export type NewAccount = {
  id: string;
  displayName: string;
  email: string | null;
  locale: string;
  invite: GoodInvite;
  link?: IdToken;
  passkey?: NewPasskey;
  /** What the person calls the passkey. */
  passkeyLabel?: string | null;
  /** What the device is called. */
  label: string;
  /** Statements of the caller's own, before everything else. */
  first?: Stmt[];
};

/** The statement that stores a new passkey. */
export function insertPasskey(
  p: NewPasskey,
  account: string,
  label: string | null,
  now: number,
): Stmt {
  const row = {
    id: p.credentialId,
    account,
    alg: p.alg,
    count: p.signCount,
    transports: JSON.stringify(p.transports),
    aaguid: p.aaguid,
    backed_up: p.backedUp ? 1 : 0,
    label,
    now,
  };
  return stmt(HOT_STATEMENTS.insertPasskey, JSON.stringify(row), p.publicKey);
}

/**
 * Makes an account with its ten recovery codes, uses its invite up and signs this device in, in one
 * batch. The codes are in the answer and nowhere else. 'stale' when the invite, the login, the passkey or
 * the device is no longer what the caller found, or a group has the id; then nothing was written.
 */
export async function createAccount(ctx: Ctx, a: NewAccount): Promise<SignupReply | 'stale'> {
  const { deps, now } = ctx;
  const H = HOT_STATEMENTS;
  const { id, displayName: name, email, locale, invite, link, passkey, label } = a;
  const inviter = invite.row?.created_by ?? null;
  const { shown, hashes } = await newCodes(deps.rng);
  const blob = new Uint8Array(hashes.flatMap((hash) => Array.from(hash)));
  const account = {
    id,
    name,
    email,
    locale,
    role: invite.owner ? 'owner' : 'member',
    invited_by: inviter,
    // The password is older than the token. So a reset before the first sign-in is noticed too.
    pw_updated_at: link === undefined ? null : link.iat * 1_000,
    now,
  };
  const outcome = await mintAccountSession(ctx, {
    accountId: id,
    eventSeq: 0,
    epoch: 1,
    how: link === undefined ? 'passkey' : 'password',
    fresh: true,
    ...(passkey === undefined ? {} : { passkeyCreatedAt: now }),
    label,
    locale,
    first: [
      ...(a.first ?? []),
      ...(invite.owner
        ? [stmt(H.metaPut, OWNER_DONE, id)]
        : [stmt(H.guardInvite, invite.id, now), stmt(H.useInvite, invite.id, id, now)]),
      stmt(H.guardNewAccount, id),
      stmt(H.insertAccount, JSON.stringify(account)),
      ...(link ? [stmt(H.insertAuthLink, link.iss, link.sub, id, link.email, now)] : []),
      ...(passkey ? [insertPasskey(passkey, id, a.passkeyLabel ?? null, now)] : []),
      stmt(H.insertCodes, blob, id, now),
    ],
    others:
      inviter === null ? [] : [{ ...event('invite.used', { i: invite.id }), a: inviter, k: 1 }],
  });
  if (outcome !== 'ok') return outcome;
  ctx.count('accounts');
  return { ...sessionReply(id, name), codes: shown };
}
