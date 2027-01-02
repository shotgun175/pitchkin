import { HOT_STATEMENTS, type AuthLinkAccountRow } from '@pitchkin/db';
import {
  newEntityId,
  type Fresh,
  type PasswordChanged,
  type PwnedRange,
  type Reset,
  type Signin,
  type Signup,
} from '@pitchkin/engine';
import { clearSessionCookie } from '../auth/cookies';
import { hmacSha256, serverSubkey } from '../auth/keys';
import { labelOf } from '../auth/label';
import { requireInvite } from '../auth/invite';
import {
  guardSession,
  planTwice,
  requireNoOther,
  requireSignedOut,
  signInWith,
  stmt,
  type Mint,
} from '../auth/sign-in';
import type { Session } from '../auth/session';
import { createAccount } from '../auth/signup';
import { refuseCap, requireCap, resetState, takeCap } from '../limits';
import { loadSession, WIPE } from '../mw/level';
import { fail, reply } from '../mw/problem';
import { toB64url } from '../ports/b64';
import type { IdToken } from '../ports/id-token';
import type { Ctx } from '../route';
import { commitWrites } from '../write/commit';
import { emptyWriteSet } from '../write/types';

/** How long after the password was typed a token still signs in, in seconds. */
const TOKEN_SECONDS = 300;
/** How much newer the time of a password must be to mean that it was reset, in milliseconds. */
const RESET_MS = 1_000;
/** How long a phone waits before it asks again when Google does not answer, in seconds. */
const UPSTREAM_SECONDS = 5;

/** Ends the request because of its token, whatever is wrong with it. */
function refuseToken(ctx: Ctx): never {
  ctx.count('signin_fail');
  return fail('token_invalid');
}

/** Says whether a time of a token, in seconds, is at most 5 minutes ago. */
const isRecent = (seconds: number, now: number): boolean =>
  Math.floor(now / 1_000) - seconds <= TOKEN_SECONDS;

/** The token of a login whose password was typed in the last 5 minutes. */
async function requireToken(ctx: Ctx, idToken: string): Promise<IdToken> {
  const token = await ctx.deps.tokens.verify(idToken, ctx.now);
  return token !== null && isRecent(token.authTime, ctx.now) ? token : refuseToken(ctx);
}

/** When the password of a login last changed, as Google says. Without an answer nobody is signed in. */
async function requirePasswordTime(ctx: Ctx, idToken: string): Promise<number> {
  const answer = await ctx.deps.passwords.passwordUpdatedAt(idToken);
  if (answer === 'refused') return refuseToken(ctx);
  if (answer === 'unavailable')
    return fail('upstream_unavailable', { retryAfter: UPSTREAM_SECONDS });
  return answer.at;
}

/** The account of a login, or null. The owner has passkeys only, so a password never opens that one. */
async function accountOf(ctx: Ctx, { iss, sub }: IdToken): Promise<AuthLinkAccountRow | null> {
  const row = await ctx.deps.db.first<AuthLinkAccountRow>(HOT_STATEMENTS.authLink, iss, sub);
  if (row?.role === 'owner') return refuseToken(ctx);
  return row;
}

/** What every sign-in with a password has in common. */
function passwordMint(ctx: Ctx, account: AuthLinkAccountRow, locale: string): Mint {
  return {
    accountId: account.account_id,
    eventSeq: account.event_seq,
    epoch: account.session_epoch,
    how: 'password',
    fresh: true,
    label: labelOf(ctx),
    locale,
    last: [],
  };
}

/** Adds what a sign-in learns of its password. One that is newer than the one known was reset. */
function noticePassword(mint: Mint, account: AuthLinkAccountRow, at: number): void {
  const { account_id: id, pw_updated_at: known } = account;
  if (known === null) mint.last?.push(stmt(HOT_STATEMENTS.fillPasswordTime, id, at));
  else if (at > known + RESET_MS) mint.bumpEpoch = { how: 'reset', pwUpdatedAt: at };
}

/** Signs in with a password. A password that is newer than the one known ends every other session. */
export async function signIn(ctx: Ctx, { idToken, locale }: Signin): Promise<Response> {
  const token = await requireToken(ctx, idToken);
  // Before the ledger is asked anything: only whoever holds a login can use its count up.
  await requireCap(ctx, 'signin', token.sub);
  return signInWith(ctx, 'none', async () => {
    const account = await accountOf(ctx, token);
    if (account === null) fail('no_account');
    if (account.status !== 'active') fail('account_deactivated');
    requireNoOther(ctx, account.account_id);
    // A second plan asks again: the password may have been reset since the first.
    const at = await requirePasswordTime(ctx, idToken);
    const mint = passwordMint(ctx, account, locale);
    noticePassword(mint, account, at);
    return { name: account.display_name, mint };
  });
}

/**
 * Makes an account from an invite and a login whose email was verified. The login comes first: when its
 * account is there already, an answer that was lost had used the invite, and the phone must keep it.
 */
export async function signUp(ctx: Ctx, input: Signup): Promise<Response> {
  const { invite, idToken, displayName, locale } = input;
  const { deps, now } = ctx;
  const link = await deps.tokens.verify(idToken, now);
  // When the password was typed says nothing here: the email may be verified much later.
  if (link === null || !link.emailVerified || !isRecent(link.iat, now)) return refuseToken(ctx);
  const session = await planTwice(ctx, 'none', async () => {
    const taken = await deps.db.first(HOT_STATEMENTS.authLink, link.iss, link.sub);
    if (taken !== null) fail('conflict');
    const good = await requireInvite(ctx, invite);
    // The owner has passkeys only.
    if (good.owner) fail('forbidden');
    requireSignedOut(ctx);
    const id = newEntityId(deps.clock, deps.rng);
    const account = { id, displayName, email: link.email, locale, invite: good, link };
    const made = await createAccount(ctx, { ...account, label: labelOf(ctx) });
    return made === 'stale' ? made : { done: made };
  });
  return reply(ctx, session);
}

/**
 * Proves the password again on a device that is signed in. With changed, the person changed it in the app
 * just now, which its time confirms: without a newer one, as when a phone asks again, nothing changed.
 */
async function prove(ctx: Ctx, idToken: string, changed: boolean): Promise<Response> {
  const token = await requireToken(ctx, idToken);
  await requireCap(ctx, 'fresh', (ctx.session as Session).deviceId);
  return signInWith(ctx, changed ? 'fresh' : 'account', async () => {
    const session = ctx.session as Session;
    const account = await accountOf(ctx, token);
    if (account === null || account.account_id !== session.accountId) fail('forbidden');
    const at = await requirePasswordTime(ctx, idToken);
    const mint = passwordMint(ctx, account, session.locale ?? 'en');
    const { pw_updated_at: known } = account;
    if (!changed) noticePassword(mint, account, at);
    else if (known === null || at > known) mint.bumpEpoch = { how: 'app', pwUpdatedAt: at };
    return { name: account.display_name, mint };
  });
}

/** Proves the password again, for a step that asks for a sign-in of the last minutes. */
export const fresh = (ctx: Ctx, { idToken }: Fresh): Promise<Response> =>
  prove(ctx, idToken, false);

/** Takes note of a changed password and signs every other device out. */
export const passwordChanged = (ctx: Ctx, { idToken }: PasswordChanged): Promise<Response> =>
  prove(ctx, idToken, true);

/**
 * Asks Google to send a reset email. Neither the answer nor its time tells whether the address has an
 * account, was asked for before, or got an email: before the answer there is one question to the
 * database, the same for everybody, and only the emails that are left for all can refuse a request.
 */
export async function requestReset(ctx: Ctx, { email, locale }: Reset): Promise<Response> {
  const address = email.trim().toLowerCase();
  const state = await resetState(ctx, address);
  if (state.isBusy) refuseCap(ctx, 'reset_all');
  ctx.wait(sendReset(ctx, address, locale, state));
  return reply(ctx, { ok: true });
}

/**
 * What is done for a reset email once the answer is on its way. An address of nobody here counts against
 * a limit of its own; past it nothing is written, or anybody could fill the ledger with made-up
 * addresses. Rows are written on some of these paths and not on others, which nobody can time any more;
 * the number of questions stays the same all the same, because the log has it for each request.
 */
async function sendReset(
  ctx: Ctx,
  address: string,
  locale: string,
  { cap, hasRoom }: Awaited<ReturnType<typeof resetState>>,
): Promise<void> {
  const { deps } = ctx;
  const key = await serverSubkey(deps.env.serverKey, 'email');
  const name = toB64url(await hmacSha256(key, address));
  if (!hasRoom) {
    await resetState(ctx, address);
    await resetState(ctx, address);
  } else if (!(await takeCap(ctx, 'reset', name))) await resetState(ctx, address);
  // The last one of all may have gone to somebody else since the answer, which said nothing of it.
  else if (await takeCap(ctx, cap)) await deps.passwords.sendReset(address, locale);
}

/** Signs this device out for good and has the browser drop what it holds. */
export async function signOut(ctx: Ctx): Promise<Response> {
  const { deps, now } = ctx;
  const session = ctx.session as Session;
  const { deviceId, accountId, label } = session;
  const guard = await guardSession(session);
  const payload = JSON.stringify({ l: label });
  const committed = await commitWrites(deps.db, now, {
    ...emptyWriteSet(),
    first: [guard],
    events:
      accountId === null
        ? []
        : [{ a: accountId, k: 1, kind: 'device.signout', device_id: deviceId, payload }],
    last: [stmt(HOT_STATEMENTS.revokeDevice, deviceId, now, guard.params[1] ?? null)],
  });
  if (committed !== 'ok') {
    // Signed out from elsewhere, or signed in anew: the session says which.
    await loadSession(ctx, 'device');
    fail('busy');
  }
  ctx.setCookies.push(clearSessionCookie(deps.env));
  return reply(ctx, { ok: true }, { headers: WIPE });
}

/** Passes on the breached passwords of a prefix; null when they cannot be had, which blocks nobody. */
export async function pwnedRange(ctx: Ctx, { prefix }: PwnedRange): Promise<Response> {
  // The device's own limit first, so that one phone uses nothing up for the others.
  if (ctx.session !== null) await requireCap(ctx, 'pwned', ctx.session.deviceId);
  await requireCap(ctx, 'pwned_all');
  return reply(ctx, { range: await ctx.deps.pwned.range(prefix.toUpperCase()) });
}
