import type { Config } from '../env';
import { trimOws } from '../mw/ows';

/** How long a session lasts after its last use, in seconds. */
export const SESSION_SECONDS = 90 * 86_400;

/** Says whether the environment runs without https. The settings say so, never the request. */
const plain = (cfg: Config): boolean => cfg.environment === 'dev';

/**
 * The name of a cookie. The prefix makes a browser take it only over https, from this host and for all
 * of it, so no other host can set it.
 */
function cookieName(cfg: Config, name: string): string {
  return plain(cfg) ? name : `__Host-${name}`;
}

/** A Set-Cookie value that no script can read and no other site can make the browser send. */
function setCookie(cfg: Config, name: string, value: string, seconds: number): string {
  const secure = plain(cfg) ? '' : ' Secure;';
  return `${cookieName(cfg, name)}=${value}; Path=/; Max-Age=${seconds};${secure} HttpOnly; SameSite=Strict`;
}

/**
 * The value of a cookie of the request, or null. Its name must be exactly the one asked for: a browser
 * lets a sibling host set a name that only looks like it, such as one after a wide space.
 */
function readCookie(cfg: Config, req: Request, name: string): string | null {
  const start = `${cookieName(cfg, name)}=`;
  const pairs = (req.headers.get('cookie') ?? '').split(';').map(trimOws);
  return pairs.find((pair) => pair.startsWith(start))?.slice(start.length) ?? null;
}

/** The session's cookie. */
const SESSION = 'pk_s';

/** The cookie that signs a device in. */
export function sessionCookie(cfg: Config, id: string, secret: string): string {
  return setCookie(cfg, SESSION, `${id}.${secret}`, SESSION_SECONDS);
}

/** The cookie that signs a device out. */
export function clearSessionCookie(cfg: Config): string {
  return setCookie(cfg, SESSION, '', 0);
}

/**
 * The device id and the secret a request came with; null without a cookie of the session's name, and
 * 'malformed' when the first one of that name holds no session.
 */
export function readSessionCookie(
  cfg: Config,
  req: Request,
): { id: string; secret: string } | 'malformed' | null {
  const value = readCookie(cfg, req, SESSION);
  if (value === null) return null;
  const [, id, secret] = /^([\w-]{22})\.([\w-]{43})$/.exec(value) ?? [];
  return id === undefined || secret === undefined ? 'malformed' : { id, secret };
}

/** How long a passkey ceremony may take, in seconds. */
export const CHALLENGE_SECONDS = 300;
/** The cookie of a passkey ceremony. */
const CHALLENGE = 'pk_c';

/** The cookie that keeps a sealed challenge until the phone answers it. */
export function challengeCookie(cfg: Config, sealed: string): string {
  return setCookie(cfg, CHALLENGE, sealed, CHALLENGE_SECONDS);
}

/** The cookie that ends a passkey ceremony. */
export function clearChallengeCookie(cfg: Config): string {
  return setCookie(cfg, CHALLENGE, '', 0);
}

/** The sealed challenge a request came with, unchecked, or null. */
export function readChallengeCookie(cfg: Config, req: Request): string | null {
  return readCookie(cfg, req, CHALLENGE);
}
