import { jwtVerify, SignJWT } from 'jose';
import type { Config } from '../env';
import { CHALLENGE_SECONDS, challengeCookie } from './cookies';
import { serverSubkey } from './keys';

/** What a passkey ceremony is for. */
const PURPOSES = ['signup', 'signin', 'add', 'fresh'] as const;

/** A passkey ceremony that has begun. Its cookie binds a challenge and gives no right to anything. */
export type Challenge = {
  /** The challenge, as base64url. */
  c: string;
  p: (typeof PURPOSES)[number];
  /** The device that began it; null for a phone without a session. */
  d: string | null;
  /** The account it is about: the caller's own, or the id a new one will have. */
  a: string | null;
  /** The invite it uses. */
  i: string | null;
};

/** The one algorithm of the cookie. */
const ALGORITHM = 'HS256';

/** Seals a ceremony into the Set-Cookie value that keeps it for 5 minutes. */
export async function sealChallenge(cfg: Config, c: Challenge, now: number): Promise<string> {
  const key = await serverSubkey(cfg.serverKey, 'challenge');
  const sealed = await new SignJWT({ ...c })
    .setProtectedHeader({ alg: ALGORITHM })
    .setExpirationTime(Math.floor(now / 1_000) + CHALLENGE_SECONDS)
    .sign(key);
  return challengeCookie(cfg, sealed);
}

/** Opens the value of the cookie; null when it is missing, over, or not what this Worker sealed. */
export async function openChallenge(
  cfg: Config,
  cookie: string | null,
  now: number,
): Promise<Challenge | null> {
  if (cookie === null) return null;
  const key = await serverSubkey(cfg.serverKey, 'challenge');
  const rules = {
    algorithms: [ALGORITHM],
    currentDate: new Date(now),
    requiredClaims: ['exp'],
  };
  const claims = await jwtVerify(cookie, key, rules).then(
    ({ payload }) => payload,
    () => null,
  );
  if (claims === null) return null;
  const { c, p, d, a, i } = claims;
  const purpose = PURPOSES.find((each) => each === p);
  const orNull = (value: unknown): value is string | null =>
    value === null || typeof value === 'string';
  if (typeof c !== 'string' || c === '' || purpose === undefined) return null;
  return orNull(d) && orNull(a) && orNull(i) ? { c, p: purpose, d, a, i } : null;
}
