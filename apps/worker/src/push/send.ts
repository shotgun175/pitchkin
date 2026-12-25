import { HOT_STATEMENTS } from '@pitchkin/db';
import { hmacSha256, serverSubkey } from '../auth/keys';
import type { Config } from '../env';
import { toB64url } from '../ports/b64';
import type { Stmt } from '../ports/db';
import type { PushSender, SendAnswer } from '../ports/push-sender';
import type { Subscription } from './subscription';

/** One phone to send to. */
export type Target = {
  /** Its device; null for a subscription that was copied before its device lost it. */
  deviceId: string | null;
  sub: Subscription;
  /** Set when its service answered 429 on the run before. */
  tries?: number;
  /** The tries so far that did not reach it. */
  runs?: number;
};

/** A target of a later run, and the time before which it is not tried; none when it was not its turn. */
export type Later = { target: Target; at?: number };

/** A device, and the address that was used: what comes of a send is about that address only. */
export type Used = { d: string; e: string };

/** What came of some sends. */
export type WaveResult = {
  /** The services that asked to wait in this run, by origin: they get nothing more in it. */
  limited: Set<string>;
  /** The devices whose service took the message; that says nothing of whether the phone got it. */
  done: Used[];
  /** The devices whose subscription is over. */
  dead: Used[];
  /** The devices with one failure more. */
  failed: Used[];
  /** The sends refused for who sent them. */
  authErrors: number;
  /** The sends refused for what they were: a fault of this Worker, which no retry mends. */
  refused: number;
  /** The targets that were given up after so many tries. */
  lost: number;
  /** The targets to send to on a later run. */
  left: Later[];
  /** How many sends were made, whatever came of them. */
  sent: number;
};

/** The options of some sends. */
export type WaveOptions = {
  cfg: Config;
  /** The most sends. */
  max: number;
  ttl: number;
  urgency: 'normal' | 'high';
  /** What the message is about: a newer one takes the place of one that a phone did not get yet. */
  scope: string;
  now: number;
  /** When the signing key was last changed, or null. */
  rotatedAt: number | null;
  /** The longest that a service may have a target wait, in seconds; a day unless it says otherwise. */
  maxWait?: number;
  /** The services that asked to wait earlier in this run, by origin; those that ask now are added. */
  limited?: Set<string>;
};

/** The most connections one run holds open at a time. */
const WAVE = 6;
/** How long a target waits after each try that its service failed, in milliseconds; then it is given up. */
const BACKOFF_MS = [60_000, 300_000, 1_800_000, 7_200_000];
/** The shortest and the longest time a target waits because its service asks for it, in seconds. */
const [MIN_WAIT, MAX_WAIT] = [60, 86_400];
/** How long after a new signing key a refused signature means a subscription of the old key. */
const ROTATION_MS = 30 * 86_400_000;

/** The topic of a device and a scope: a push service cannot tell from it who shares a scope. */
export async function topicFor(cfg: Config, scope: string, deviceId: string): Promise<string> {
  const key = await serverSubkey(cfg.serverKey, 'topic');
  return toB64url(await hmacSha256(key, `${scope}:${deviceId}`)).slice(0, 32);
}

/**
 * Whether a service asks to wait. Windows says so with 406; that is from memory of what Microsoft
 * documents for its notification service and was never tried.
 */
const asksToWait = (status: number, { hostname }: URL): boolean =>
  status === 429 || (status === 406 && hostname.endsWith('.notify.windows.com'));

/** Adds what came of one send to the result, and gives the target back when it is tried again. */
function settle(r: WaveResult, to: Target, answer: SendAnswer, o: WaveOptions): Later | null {
  const { status } = answer;
  const { deviceId, sub } = to;
  const runs = (to.runs ?? 0) + 1;
  const url = new URL(sub.endpoint);
  const note = (list: Used[]): void => {
    if (deviceId !== null) list.push({ d: deviceId, e: sub.endpoint });
  };
  /** The target for a later run, after the wait that its tries call for or a longer one that is asked for. */
  const again = (wait?: number): Later | null => {
    const pause = BACKOFF_MS[runs - 1];
    if (pause === undefined) {
      r.lost += 1;
      return null;
    }
    const limited = wait === undefined ? {} : { tries: 1 };
    return { target: { deviceId, sub, ...limited, runs }, at: o.now + Math.max(wait ?? 0, pause) };
  };

  if (status >= 200 && status < 300) {
    note(r.done);
    return null;
  }
  if (status === 404 || status === 410) {
    note(r.dead);
    return null;
  }
  if (asksToWait(status, url)) {
    const asked = 'retryAfter' in answer ? (answer.retryAfter ?? 0) : 0;
    r.limited.add(url.origin);
    if (to.tries !== undefined) note(r.failed);
    return again(Math.min(o.maxWait ?? MAX_WAIT, Math.max(MIN_WAIT, asked)) * 1_000);
  }
  if (status === 401 || status === 403) {
    const rotated = o.rotatedAt !== null && o.now - o.rotatedAt < ROTATION_MS;
    // A copied subscription has no row to drop, so nothing else would tell of it.
    if (rotated && deviceId !== null) note(r.dead);
    else r.authErrors += 1;
    return null;
  }
  if (status >= 400 && status < 500) {
    r.refused += 1;
    return null;
  }
  note(r.failed);
  return again();
}

/**
 * Sends a message to some targets, a few side by side, and to no more than it may. A service that asks
 * to wait gets nothing more in this run.
 */
export async function sendWaves(
  sender: PushSender,
  targets: Target[],
  make: (t: Target) => Promise<Parameters<PushSender['send']>[1]>,
  o: WaveOptions,
): Promise<WaveResult> {
  const r: WaveResult = {
    done: [],
    dead: [],
    failed: [],
    limited: o.limited ?? new Set<string>(),
    authErrors: 0,
    refused: 0,
    lost: 0,
    left: [],
    sent: 0,
  };
  const left = new Map<number, Later>();
  const waiting = [...targets.entries()];
  while (waiting.length > 0) {
    const wave: [number, Target][] = [];
    while (waiting.length > 0 && wave.length < WAVE) {
      const [at, to] = waiting.shift() as [number, Target];
      const open = r.sent + wave.length < o.max && !r.limited.has(new URL(to.sub.endpoint).origin);
      if (open) wave.push([at, to]);
      else left.set(at, { target: to });
    }
    const answers = await Promise.all(
      wave.map(async ([, to]) => {
        const [body, topic] = await Promise.all([
          make(to),
          // A copied subscription is told apart by its address.
          topicFor(o.cfg, o.scope, to.deviceId ?? to.sub.endpoint),
        ]);
        return sender.send(to.sub, body, { ttl: o.ttl, urgency: o.urgency, topic });
      }),
    );
    r.sent += wave.length;
    for (const [i, [at, to]] of wave.entries()) {
      const again = settle(r, to, answers[i] ?? { status: 0 }, o);
      if (again !== null) left.set(at, again);
    }
  }
  r.left = [...left].sort(([a], [b]) => a - b).map(([, to]) => to);
  return r;
}

/** The statement that stores what came of some sends on their devices; none when there is nothing. */
export function outcomeStmts(r: Pick<WaveResult, 'done' | 'failed' | 'dead'>, now: number): Stmt[] {
  const rows = [
    ...r.done.map((used) => ({ ...used, o: 'done' })),
    ...r.failed.map((used) => ({ ...used, o: 'failed' })),
    ...r.dead.map((used) => ({ ...used, o: 'dead' })),
  ];
  if (rows.length === 0) return [];
  return [{ sql: HOT_STATEMENTS.pushOutcomes, params: [JSON.stringify(rows), now] }];
}
