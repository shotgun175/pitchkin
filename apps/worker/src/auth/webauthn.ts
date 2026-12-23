import { HOT_STATEMENTS } from '@pitchkin/db';
import type { PasskeyVerify } from '@pitchkin/engine';
import { checkLevel, loadSession } from '../mw/level';
import { fail } from '../mw/problem';
import { toB64url } from '../ports/b64';
import type { Stmt } from '../ports/db';
import { errorLine } from '../ports/logger';
import type { AuthLevel, Ctx } from '../route';
import { InternalError } from '../write/internal';
import { openChallenge, sealChallenge, type Challenge } from './challenge-cookie';
import { clearChallengeCookie, readChallengeCookie } from './cookies';
import { sha256 } from './keys';
import { stmt } from './sign-in';

/** How long a used challenge is remembered, in milliseconds: as long as its cookie can live. */
const REMEMBER_MS = 300_000;

/** Ends a request whose answer belongs to no ceremony of this phone, or to one that is over. */
export function refuseChallenge(ctx: Ctx): never {
  ctx.count('signin_fail');
  return fail('challenge_invalid');
}

/** Ends a request whose passkey is not good, whatever is wrong with it. */
export function refusePasskey(ctx: Ctx): never {
  ctx.count('signin_fail');
  return fail('passkey_invalid');
}

/** Begins a ceremony: a new challenge, kept in the cookie. Nothing is stored. */
export async function beginCeremony(
  ctx: Ctx,
  about: Pick<Challenge, 'p' | 'a' | 'i'>,
): Promise<Uint8Array> {
  const { deps, now, session } = ctx;
  const challenge = deps.rng.fill(new Uint8Array(32));
  const ceremony = { ...about, c: toB64url(challenge), d: session?.deviceId ?? null };
  ctx.setCookies.push(await sealChallenge(deps.env, ceremony, now));
  return challenge;
}

/**
 * The ceremony that a request answers. It must be for the same purpose and the same device, and, where
 * it is about the caller's account or an invite, for the same one of those. Its cookie goes with every
 * answer.
 */
export async function openCeremony(ctx: Ctx, input: PasskeyVerify): Promise<Challenge> {
  const { deps, now, req, session } = ctx;
  ctx.setCookies.push(clearChallengeCookie(deps.env));
  const challenge = await openChallenge(deps.env, readChallengeCookie(deps.env, req), now);
  if (challenge === null || challenge.p !== input.purpose) return refuseChallenge(ctx);
  if (challenge.d !== (session?.deviceId ?? null)) return refuseChallenge(ctx);
  const { p, a, i } = challenge;
  if ((p === 'add' || p === 'fresh') && (a === null || a !== session?.accountId))
    return refuseChallenge(ctx);
  if (p === 'signup' && (a === null || i === null || i !== input.invite?.id))
    return refuseChallenge(ctx);
  return challenge;
}

/** The statements that use a challenge up, and refuse the write when it was used before. */
export async function useUp({ c, d }: Challenge, now: number): Promise<Stmt[]> {
  const H = HOT_STATEMENTS;
  const hash = await sha256(c);
  return d === null
    ? [stmt(H.useChallenge, `wa:${toB64url(hash)}`, now + REMEMBER_MS)]
    : [stmt(H.guardChallenge, d, hash), stmt(H.setChallenge, d, hash)];
}

/**
 * Does the write of a ceremony. A write that is refused has met a challenge that was used before, or
 * others changed the account meanwhile; the number of its last event says which. Only in the second case
 * is it planned once more, on what is there now.
 */
export async function useCeremony<T extends { event_seq: number }>(
  ctx: Ctx,
  ceremony: Challenge,
  level: AuthLevel,
  read: () => Promise<T>,
  attempt: (row: T) => Promise<Response | 'stale'>,
): Promise<Response> {
  let row = await read();
  for (let tries = 0; tries < 2; tries += 1) {
    const outcome = await attempt(row);
    if (outcome !== 'stale') return outcome;
    await loadSession(ctx, level);
    if ((ctx.session?.deviceId ?? null) !== ceremony.d) return refuseChallenge(ctx);
    checkLevel(ctx, level);
    const before = row.event_seq;
    row = await read();
    if (row.event_seq === before) return refuseChallenge(ctx);
  }
  ctx.deps.log.error(errorLine('', new InternalError('stale_account')));
  return fail('busy');
}
