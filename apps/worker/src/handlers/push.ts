import { HOT_STATEMENTS } from '@pitchkin/db';
import type { PushSubscriptionBody } from '@pitchkin/engine';
import { sha256 } from '../auth/keys';
import type { Session } from '../auth/session';
import { requireCap } from '../limits';
import { loadSession } from '../mw/level';
import { fail, reply } from '../mw/problem';
import { endpointOf, keysFit, type Subscription } from '../push/subscription';
import type { Ctx } from '../route';

/** Ends the request over a part of the subscription that cannot be used. */
const refuse = (path: 'endpoint' | 'keys'): never =>
  fail('invalid', { details: { issues: [{ path, code: 'invalid' }] } });

/** Says whether a device has exactly this subscription. Its keys are read only when the address is the same. */
async function isStored({ deps }: Ctx, session: Session, s: Subscription): Promise<boolean> {
  if (session.subscriptionEndpoint !== s.endpoint) return false;
  const row = await deps.db.first<{ push_p256dh: string; push_auth: string }>(
    HOT_STATEMENTS.pushKeys,
    session.deviceId,
  );
  return row?.push_p256dh === s.p256dh && row.push_auth === s.auth;
}

/** Stores where the device of the request takes push messages. */
export async function subscribe(ctx: Ctx, input: PushSubscriptionBody): Promise<Response> {
  const session = ctx.session as Session;
  const endpoint = endpointOf(input.endpoint) ?? refuse('endpoint');
  const s = { endpoint, ...input.keys };
  if (!keysFit(s)) refuse('keys');
  if (await isStored(ctx, session, s)) return reply(ctx, { ok: true });
  await requireCap(ctx, 'push_sub', session.deviceId);
  const [, secret = ''] = session.cookieValue.split('.');
  const { deviceId } = session;
  const hash = await sha256(secret);
  const [stored] = await ctx.deps.db.batch([
    { sql: HOT_STATEMENTS.storePush, params: [deviceId, hash, s.endpoint, s.p256dh, s.auth] },
    { sql: HOT_STATEMENTS.clearSamePush, params: [deviceId, s.endpoint] },
  ]);
  if (stored?.changes !== 1) {
    // The session ended since it was read. Reading it again tells the phone how.
    await loadSession(ctx, 'device');
    // A guest whose session lives has no place in any group, so nobody would write to it. It may join
    // again: only a session that is over is answered by a 401, on which a phone deletes its copies.
    fail(session.kind === 'guest' ? 'forbidden' : 'busy');
  }
  return reply(ctx, { ok: true });
}

/** Forgets where the device of the request takes push messages. */
export async function unsubscribe(ctx: Ctx): Promise<Response> {
  const session = ctx.session as Session;
  if (session.subscriptionEndpoint !== null)
    await ctx.deps.db.run(HOT_STATEMENTS.clearPush, session.deviceId);
  return reply(ctx, { ok: true });
}
