import { HOT_STATEMENTS } from '@pitchkin/db';
import type { PushPayload } from '@pitchkin/engine';
import type { Stmt } from '../ports/db';
import { padPayload } from '../push/payload';
import {
  outcomeStmts,
  sendWaves,
  type Target,
  type WaveOptions,
  type WaveResult,
} from '../push/send';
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

/** Those of some devices of an account that still take messages, in the same order. */
export const stillLive = (
  { deps, now }: Run,
  accountId: string,
  devices: readonly string[],
): Promise<LiveDevice[]> =>
  deps.db.all<LiveDevice>(HOT_STATEMENTS.pushTargetsLeft, accountId, JSON.stringify(devices), now);

/** A device as something to send to. */
export const targetOf = ({ id, endpoint, p256dh, auth }: LiveDevice): Target => ({
  deviceId: id,
  sub: { endpoint, p256dh, auth },
});

/** The meta rows that say who the owner is, and when the signing key was last changed, in milliseconds. */
export const [OWNER, ROTATED] = ['owner_setup_done', 'vapid_rotated_at'];

/** What the meta rows say that sending needs, by key. A run reads them once. */
export async function metaOf(run: Run): Promise<ReadonlyMap<string, string>> {
  if (run.meta === null) {
    const rows = await run.deps.db.all<{ key: string; value: string }>(
      HOT_STATEMENTS.metaRead,
      JSON.stringify([OWNER, ROTATED]),
    );
    run.meta = new Map(rows.map(({ key, value }) => [key, value]));
  }
  return run.meta;
}

/** A time that a meta row holds; null when there is none. */
export function timeOf(text: string | undefined): number | null {
  return text !== undefined && /^\d{1,16}$/.test(text) ? Number(text) : null;
}

/**
 * Sends one message to some targets, as far as this run may and with some left for those who wait, and
 * gives what came of it with the statements that store it on the devices.
 */
export async function pushTo(
  run: Run,
  targets: Target[],
  payload: PushPayload,
  o: Pick<WaveOptions, 'scope' | 'urgency' | 'rotatedAt' | 'maxWait'>,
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
    max: Math.min(Math.max(1, budget.pushesLeft - run.keep), budget.queriesLeft() - 1),
    ttl: TTL_SECONDS,
    now,
    limited,
  });
  if (result.sent > 0) run.count('push_sent', result.sent);
  if (result.authErrors > 0) run.count('push_auth_errors', result.authErrors);
  const { lost, refused, authErrors } = result;
  // What never reaches a phone is told by a code and counted, since nobody would miss it otherwise.
  if (lost + refused > 0) run.count('push_lost', lost + refused);
  const codes = [
    ...(authErrors > 0 ? (['push_auth'] as const) : []),
    ...(refused > 0 ? (['push_refused'] as const) : []),
    ...(lost > 0 ? (['push_lost'] as const) : []),
  ];
  for (const code of codes) deps.log.error({ rid: '', name: 'PushError', code });
  return { result, writes: outcomeStmts(result, now) };
}
