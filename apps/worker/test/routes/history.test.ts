import { env } from 'cloudflare:workers';
import { newEntityId } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import { overrideDeps } from '../../src/deps';
import { apply, person, stored, type Who } from '../helpers/apply';
import { dumpAll } from '../helpers/db';
import { creates, op } from '../helpers/plan';
import { askHistory, history } from '../helpers/reads';
import { problemOf } from '../helpers/request';
import { fill, given, log, sync } from '../helpers/sync';

const rng = seededRng(15);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** Ana's group with ops up to a seq. */
async function started(to: number, letters?: number): Promise<{ g: string; ana: Who }> {
  const [g, ana] = [newId(), await person()];
  await apply(ana, [{ ...creates(g), id: newId() }]);
  if (to > 3) await fill(g, to, letters);
  return { g, ana };
}

/** The seqs from one down to another. */
const down = (from: number, to: number): number[] =>
  Array.from({ length: from - to + 1 }, (_, i) => from - i);

describe('older history', () => {
  it('goes back 100 ops at a time to the first', async () => {
    const { g, ana } = await started(300);
    const all = (await stored(g)).ops;
    for (const [before, from, to, more] of [
      [250, 249, 150, true],
      [150, 149, 50, true],
      [50, 49, 1, false],
      [102, 101, 2, true],
      [101, 100, 1, false],
      [2, 1, 1, false],
    ] as const) {
      const reply = await history(ana, g, before);
      expect([reply.ops.map(({ seq }) => seq), reply.more]).toEqual([down(from, to), more]);
      expect(reply.ops).toEqual(all.slice(to - 1, from).reverse());
    }
  });

  it('stops before 512 KB of text, but never before its first op', async () => {
    const { g, ana } = await started(14, 60_000);
    await fill(g, 15, 600_000);
    const page = async (before: number): Promise<[number[], boolean]> => {
      const { ops, more } = await history(ana, g, before);
      return [ops.map(({ seq }) => seq), more];
    };
    expect(await page(16)).toEqual([[15], true]);
    expect(await page(15)).toEqual([down(14, 7), true]);
    expect(await page(7)).toEqual([down(6, 1), false]);
  });

  it.each(['', '1', '0', '-3', '2.5', '1e3', '0x10', ' 5', '05', 'x', '9007199254740993'])(
    'does not go back from %j',
    async (before) => {
      const { g, ana } = await started(3);
      const held = await dumpAll();
      const refused = await askHistory(ana, g, encodeURIComponent(before));
      expect((await problemOf(refused)).slice(0, 2)).toEqual([400, 'invalid']);
      expect(await dumpAll()).toEqual(held);
    },
  );

  it('works for a deleted group', async () => {
    const { g, ana } = await started(3);
    await apply(ana, [op('group.delete', { g, b: 1 })]);
    expect((await history(ana, g, 5)).ops.map(({ kind }) => kind)[0]).toBe('group.delete');
  });

  it('is 300 pages a day for a device, of all its groups together', async () => {
    const { g, ana } = await started(5);
    const other = newId();
    await apply(ana, [{ ...creates(other), id: newId() }]);
    await history(ana, g, 3);
    await env.LEDGER.prepare('UPDATE counters SET n = 299 WHERE bucket = ?1')
      .bind(`history:${ana.device}`)
      .run();
    await history(ana, other, 3);
    const before = await dumpAll();
    const refused = await askHistory(ana, g, 3);
    expect(refused.headers.get('retry-after')).toBe('86400');
    expect(await problemOf(refused)).toEqual([429, 'daily_cap']);
    expect(await dumpAll()).toEqual(before);
  });

  it('adds what it read to the rows of the day, and stays in its budget', async () => {
    const { g, ana } = await started(300);
    // The first request of an isolate also reads which environment it is in.
    await sync(ana);
    const rows = async (): Promise<number> =>
      (await dumpAll()).devices.find(({ id }) => id === ana.device)?.['rows_n'] as number;
    const start = await rows();
    await history(ana, g, 250);
    const added = (await rows()) - start;
    // 100 ops, and more to add them up, but not the row where the count is.
    expect(added).toBeGreaterThan(300);
    expect(added).toBe((log.requests.at(-1)?.rr ?? 0) - 1);
    const budget = BUDGETS['GET /api/groups/:group/history#page'];
    const { q, rr = 9_999, rw } = log.requests.at(-1) ?? {};
    expect([q, rw]).toEqual([budget?.queries, budget?.written]);
    expect(rr).toBeLessThanOrEqual(budget?.read ?? 0);
    expect(rr * 1.3).toBeGreaterThan(budget?.read ?? 0);
  });
});
