import type { Clock, Rng } from '@pitchkin/engine';

/** 2026-10-15T00:00:00Z: the time test clocks start from (spec 12.11). */
export const TEST_EPOCH = 1_792_022_400_000;

/** A seeded Rng (mulberry32): the same seed always gives the same bytes; never Math.random (spec 12.1, 12.11). */
export function seededRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    fill: (bytes: Uint8Array): Uint8Array => {
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = next() & 0xff;
      return bytes;
    },
  };
}

/** A Clock that reads the same time until it is advanced. */
export type TestClock = Clock & { readonly advance: (ms: number) => void };

/** A fixed test Clock starting at startMs. */
export function testClock(startMs: number): TestClock {
  let now = startMs;
  return {
    now: (): number => now,
    advance: (ms: number): void => {
      now += ms;
    },
  };
}
