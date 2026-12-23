import type { Rng } from '@pitchkin/engine';
import type { SyncMeta } from './types';

const SECOND = 1_000;
const DAY = 86_400_000;
/** The least time between two rounds. */
export const GAP = 2 * SECOND;
/** The least time between two rounds that only the clock asks for. */
const TICK = 30 * SECOND;
/** How far after midnight the phones that wait for it spread out. */
const SPREAD = 600 * SECOND;
/** The waits after rounds in a row that the server could not serve, in seconds. */
const WAITS = [5, 10, 20, 40, 80, 160, 300] as const;
/** One more than the largest number four bytes hold. */
const SPAN = 2 ** 32;

/** What may start a round. */
export type Trigger = 'open' | 'visible' | 'online' | 'change' | 'push' | 'tick';

/** A random whole number from 0 to below `below`. */
export function drawn(rng: Rng, below: number): number {
  const bytes = rng.fill(new Uint8Array(4));
  const value = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  return Math.floor((below * value) / SPAN);
}

/**
 * When the round a trigger asks for may start: now, or once the last wait is over. No wait is longer
 * than a day and the spread after it, so a later time means that the clock was set back since.
 */
export function dueAt(m: SyncMeta, trigger: Trigger, now: number): number {
  if (m.nextAt > now + DAY + SPREAD) return now;
  return Math.max(now, trigger === 'tick' ? m.nextAt + TICK - GAP : m.nextAt);
}

/** The wait after the nth round in a row that failed, n from 0: one half to one and a half of its step. */
export function waitAfter(n: number, rng: Rng): number {
  const step = WAITS[Math.min(n, WAITS.length - 1)] as number;
  return step * 500 + drawn(rng, step * SECOND);
}

/** The next midnight UTC, when Cloudflare's daily limits start over, and up to ten minutes. */
export const afterMidnight = (now: number, rng: Rng): number =>
  now - (now % DAY) + DAY + drawn(rng, SPREAD);

/** The wait before trying again what the server was too busy for: 0.2 to 1.5 seconds. */
export const busyWait = (rng: Rng): number => 200 + drawn(rng, 1_301);
