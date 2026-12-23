import { HOT_STATEMENTS } from '@pitchkin/db';
import type { PushPayload } from '@pitchkin/engine';
import type { Stmt } from '../ports/db';
import { padPayload } from '../push/payload';
import { outcomeStmts, sendWaves, type Target, type WaveResult } from '../push/send';
import type { Run } from './types';

/** How long a push service keeps a message for a phone that is off, in seconds. */
const TTL_SECONDS = 86_400;

/** A device that takes messages: its subscription, and when it was seen last. */
export type LiveDevice = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  last_seen_at: number;
};

/** The live devices of an account with a subscription, but for the one that did its event of a number. */
export const liveDevices = (
  { deps, now }: Run,
  accountId: string,
  event: number | null,
): Promise<LiveDevice[]> =>
  deps.db.all<LiveDevice>(HOT_STATEMENTS.pushTargets, accountId, event, now);

/** A device as something to send to. */
export const targetOf = ({ id, endpoint, p256dh, auth }: LiveDevice): Target => ({
  deviceId: id,
  sub: { endpoint, p256dh, auth },
});

/** The values of some meta rows, by key. */
export async function metaOf({ deps }: Run, ...keys: string[]): Promise<Map<string, string>> {
  const rows = await deps.db.all<{ key: string; value: string }>(
    HOT_STATEMENTS.metaRead,
    JSON.stringify(keys),
  );
  return new Map(rows.map(({ key, value }) => [key, value]));
}

/** The meta row that says when the signing key was last changed, in milliseconds. */
export const ROTATED = 'vapid_rotated_at';

/** A time that a meta row holds; null when there is none. */
export function timeOf(text: string | undefined): number | null {
  return text !== undefined && /^\d{1,16}$/.test(text) ? Number(text) : null;
}

/**
 * Sends one message to some targets, as far as this run may, and gives what came of it with the
 * statements that store it on the devices.
 */
export async function pushTo(
  run: Run,
  targets: Target[],
  payload: PushPayload,
  o: { scope: string; urgency: 'normal' | 'high'; rotatedAt: number | null },
): Promise<{ result: WaveResult; writes: Stmt[] }> {
  const { deps, now, budget, limited } = run;
  const body = padPayload(payload);
  const counted: typeof deps.push = {
    send: (...args) => {
      budget.takePush();
      return deps.push.send(...args);
    },
  };
  const result = await sendWaves(counted, targets, () => Promise.resolve(body), {
    ...o,
    cfg: deps.env,
    // One query is left for what came of it.
    max: Math.min(budget.pushesLeft, budget.queriesLeft() - 1),
    ttl: TTL_SECONDS,
    now,
    limited,
  });
  if (result.sent > 0) run.count('push_sent', result.sent);
  if (result.authErrors > 0) run.count('push_auth_errors', result.authErrors);
  if (result.refused > 0) deps.log.error({ rid: '', name: 'PushError', code: 'push_refused' });
  return { result, writes: outcomeStmts(result) };
}
