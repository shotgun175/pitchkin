import type { Rng } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { dueAt } from '../../../src/lib/sync/schedule';
import { EMPTY_META, type SyncMeta } from '../../../src/lib/sync/types';
import type { Reply } from '../../../src/lib/sync/ports';
import { answers, world } from './helpers/phone';
import { problem } from './helpers/server';

/** An Rng that always draws the same: 0 for the shortest wait, 128 for the middle, 255 for the longest. */
const same = (byte: number): Rng => ({
  fill: (bytes) => {
    bytes.fill(0);
    bytes[0] = byte;
    return bytes;
  },
});
const NOW = TEST_EPOCH;
const meta = (over: Partial<SyncMeta>): SyncMeta => ({ ...EMPTY_META, ...over });

/** The wait after each of some rounds in a row that all end the same way, in seconds. */
async function waits(reply: Reply, rounds: number, byte = 128): Promise<number[]> {
  const { phone } = world({ rng: same(byte) });
  phone.before = answers(reply);
  const seconds: number[] = [];
  for (let n = 0; n < rounds; n += 1) {
    expect((await phone.client.sync()).status).not.toBe('done');
    const { nextAt } = await phone.memory.meta();
    seconds.push(Math.round((nextAt - phone.clock.now()) / 1_000));
    phone.clock.advance(nextAt - phone.clock.now());
  }
  return seconds;
}

describe('when the next round is due', () => {
  it('is 30 seconds after the last one for the ticking clock', async () => {
    const { phone } = world();
    await phone.client.sync();
    const after = await phone.memory.meta();
    const ended = phone.clock.now();
    expect(dueAt(after, 'tick', ended + 29_000)).toBeGreaterThan(ended + 29_000);
    expect(dueAt(after, 'tick', ended + 30_000)).toBe(ended + 30_000);
  });

  it.each(['open', 'visible', 'online', 'change', 'push'] as const)(
    'is at once on %s, but never within 2 seconds of the last',
    async (trigger) => {
      const { phone } = world();
      expect(dueAt(meta({}), trigger, NOW)).toBe(NOW);
      await phone.client.sync();
      const after = await phone.memory.meta();
      const ended = phone.clock.now();
      expect(dueAt(after, trigger, ended + 500)).toBe(ended + 2_000);
      expect(dueAt(after, trigger, ended + 2_500)).toBe(ended + 2_500);
    },
  );

  it('waits out a pause of the server for every trigger', () => {
    const paused = meta({ nextAt: NOW + 60_000, backoff: 2 });
    expect(dueAt(paused, 'open', NOW)).toBe(NOW + 60_000);
    expect(dueAt(paused, 'tick', NOW)).toBeGreaterThanOrEqual(NOW + 60_000);
  });

  it('is now when the clock of the phone was set back by days', () => {
    expect(dueAt(meta({ nextAt: NOW + 3 * 86_400_000 }), 'open', NOW)).toBe(NOW);
  });
});

describe('the wait after a round that failed', () => {
  it('doubles up to five minutes, times one half to one and a half', async () => {
    const failed = problem(500, 'internal');
    expect(await waits(failed, 9)).toEqual([5, 10, 20, 40, 80, 160, 300, 300, 300]);
    expect(await waits(failed, 7, 0)).toEqual([3, 5, 10, 20, 40, 80, 150]);
    expect(await waits(failed, 7, 255)).toEqual([7, 15, 30, 60, 120, 239, 449]);
  });

  it('is never less than the server asks for', async () => {
    expect(await waits(problem(429, 'rate_limited', { retryAfter: 60 }), 6)).toEqual([
      60, 60, 60, 60, 80, 160,
    ]);
    expect(await waits(problem(503, 'maintenance', { retryAfter: 300 }), 1)).toEqual([300]);
  });

  it('starts over after a round that worked', async () => {
    const { phone } = world({ rng: same(128) });
    phone.before = answers(problem(500, 'internal'));
    for (let n = 0; n < 4; n += 1) await phone.client.sync();
    phone.before = () => null;
    await phone.client.sync();
    expect((await phone.memory.meta()).backoff).toBe(0);
  });

  it('is not made short again by a round without a network', async () => {
    const { phone } = world({ rng: same(128) });
    phone.before = answers(problem(500, 'internal'));
    for (let n = 0; n < 3; n += 1) await phone.client.sync();
    phone.before = answers({ kind: 'offline' });
    await phone.client.sync();
    expect((await phone.memory.meta()).backoff).toBe(3);
  });

  it.each([429, 403])('lasts until midnight UTC after a page with %i', async (status) => {
    const { phone } = world({ rng: same(0) });
    phone.clock.advance(20 * 3_600_000);
    phone.before = answers({ kind: 'blocked', status });
    expect((await phone.client.sync()).status).toBe('waiting');
    const midnight = TEST_EPOCH + 86_400_000;
    expect((await phone.memory.meta()).nextAt).toBe(midnight);
    const later = world({ rng: same(255) }).phone;
    later.clock.advance(20 * 3_600_000);
    later.before = answers({ kind: 'blocked', status });
    await later.client.sync();
    const { nextAt } = await later.memory.meta();
    expect(nextAt).toBeGreaterThan(midnight + 590_000);
    expect(nextAt).toBeLessThanOrEqual(midnight + 600_000);
  });

  it('is short without a network, and does not grow', async () => {
    expect(await waits({ kind: 'offline' }, 3)).toEqual([2, 2, 2]);
  });
});
