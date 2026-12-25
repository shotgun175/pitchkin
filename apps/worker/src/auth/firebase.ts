import {
  createRemoteJWKSet,
  customFetch,
  jwksCache,
  jwtVerify,
  type JWKSCacheInput,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import type { Config } from '../env';
import { isPinned } from '../mw/envpin';
import type { IdToken, IdTokenVerifier } from '../ports/id-token';
import type { Send } from '../ports/upstream';
import { unsignedClaims, usesEmulator } from './emulator';

declare const __DEV_AUTH_EMULATOR__: boolean;

/** The most bytes of a token, checked before anything reads it. */
const MAX_BYTES = 4_096;
/** How far ahead a token's times may be, for clocks that differ, in seconds. */
const AHEAD_SECONDS = 60;
/** The longest id of a login, in characters. */
const MAX_SUBJECT = 128;

/** Where Google publishes the keys of its tokens. */
const KEYS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
/** The keys as they were last fetched, for every request of this isolate. */
const fetchedKeys: JWKSCacheInput = {};

/** The public keys of Google's tokens, kept by each isolate for 6 hours and fetched with send. */
export function googleKeys(send: Send): JWTVerifyGetKey {
  let keys: JWTVerifyGetKey | null = null;
  // Built when a token is there to check, which most requests have not.
  return (header, token) => {
    keys ??= createRemoteJWKSet(new URL(KEYS_URL), {
      cacheMaxAge: 21_600_000,
      cooldownDuration: 30_000,
      [jwksCache]: fetchedKeys,
      [customFetch]: send,
    });
    return keys(header, token);
  };
}

/** The claims of a token whose signature is good, or of an unsigned one where the emulator makes them. */
async function claimsOf(
  token: string,
  config: Config,
  keys: JWTVerifyGetKey,
  now: number,
): Promise<JWTPayload | null> {
  if (__DEV_AUTH_EMULATOR__ && usesEmulator(config)) {
    const claims = unsignedClaims(token);
    if (claims !== null) return claims;
  }
  // The algorithm is checked before the keys are asked for.
  const rules = { algorithms: ['RS256'], currentDate: new Date(now) };
  return (await jwtVerify(token, keys, rules)).payload;
}

/** The parts of a token's claims that are used, when every one of them is as it must be. */
function readClaims(claims: JWTPayload, config: Config, now: number): IdToken | null {
  const seconds = now / 1_000;
  const { iss, aud, sub, exp, iat, auth_time: authTime, email, firebase } = claims;
  // The environment pin has compared the ledger's own issuer with this one.
  if (iss !== `https://securetoken.google.com/${config.firebaseProjectId}`) return null;
  if (aud !== config.firebaseProjectId) return null;
  if (typeof sub !== 'string' || sub === '' || sub.length > MAX_SUBJECT) return null;
  if (typeof exp !== 'number' || exp <= seconds) return null;
  const past = (time: unknown): time is number =>
    typeof time === 'number' && time <= Math.floor(seconds) + AHEAD_SECONDS;
  if (!past(iat) || !past(authTime)) return null;
  const provider = (firebase as { sign_in_provider?: unknown } | null | undefined)
    ?.sign_in_provider;
  if (provider !== 'password' || typeof email !== 'string' || email === '') return null;
  return { iss, sub, email, emailVerified: claims['email_verified'] === true, authTime, iat };
}

/**
 * Checks the ID tokens of the Firebase project in the settings. Whatever is wrong gives the same null, so
 * an answer never tells which check failed. It works only once the ledger was found to belong to these
 * settings, which pins the issuer a second time.
 */
export function firebaseTokens(config: Config, keys: JWTVerifyGetKey): IdTokenVerifier {
  return {
    verify: async (token, now) => {
      if (!isPinned(config) || token.length > MAX_BYTES || token.split('.').length !== 3)
        return null;
      if (new TextEncoder().encode(token).byteLength > MAX_BYTES) return null;
      try {
        const claims = await claimsOf(token, config, keys, now);
        return claims && readClaims(claims, config, now);
      } catch {
        return null;
      }
    },
  };
}
