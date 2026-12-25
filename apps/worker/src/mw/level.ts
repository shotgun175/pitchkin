import { clearSessionCookie } from '../auth/cookies';
import { readSession, type SessionCheck } from '../auth/session';
import type { AuthLevel, Ctx } from '../route';
import { fail } from './problem';

/** What tells a browser to drop everything it holds of this site. */
export const WIPE = { 'Clear-Site-Data': '"cookies", "storage"' };

/** The levels of a route that needs an account. */
const ACCOUNT_LEVELS: ReadonlySet<AuthLevel> = new Set(['account', 'fresh', 'owner']);
/** How long a sign-in counts as fresh, in milliseconds. */
const FRESH_MS = 600_000;

/** Says whether a method only reads. */
export const reads = (method: string): boolean => method === 'GET' || method === 'HEAD';

/** Ends a request that came without the session its route needs. */
function refuseSession(ctx: Ctx, check: Exclude<SessionCheck, { ok: true }>): never {
  // Without a cookie, or with one that is not known, a sign-in may have finished meanwhile, and the
  // clearing cookie would delete its new one. A malformed one goes: nothing else would ever remove it.
  if (check.code !== 'none' && !('unknown' in check))
    ctx.setCookies.push(clearSessionCookie(ctx.deps.env));
  // Only the phone that was signed out from elsewhere wipes what it holds.
  if (check.code === 'device_revoked') fail('device_revoked', { headers: WIPE });
  return fail('signed_out');
}

/** Reads the session of a request into it. Where the level needs one, a request without one ends here. */
export async function loadSession(ctx: Ctx, level: AuthLevel): Promise<void> {
  const check = await readSession(ctx);
  ctx.session = check.ok ? check.session : null;
  if (!check.ok && level !== 'none') refuseSession(ctx, check);
}

/** Checks that the caller may do what this level guards. */
export function checkLevel({ session, now, req }: Ctx, level: AuthLevel): void {
  if (!ACCOUNT_LEVELS.has(level)) return;
  const owner = level === 'owner';
  // An owner route does not admit to anyone else that it exists.
  if (owner && session?.role !== 'owner') fail('not_found');
  if (session?.kind !== 'account') fail('forbidden');
  const fresh = session.authAt !== null && now - session.authAt <= FRESH_MS;
  if ((level === 'fresh' || (owner && !reads(req.method))) && !fresh) fail('fresh_signin_required');
}

/** Checks, inside a handler, that the caller may do what this level guards, a session included. */
export async function requireLevel(ctx: Ctx, level: AuthLevel): Promise<void> {
  // Without a session it is read once more, for the reason.
  if (ctx.session === null) await loadSession(ctx, level);
  checkLevel(ctx, level);
}
