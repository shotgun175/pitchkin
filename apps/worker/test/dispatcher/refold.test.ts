import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { apply, stored, type Who } from '../helpers/apply';
import { HOUR, MINUTE, queue, QUIET, runAt, waiting } from '../helpers/jobs';
import { ANA, BO, CY, DAY, newId, run, shared } from '../helpers/join';
import { bill, op, puts } from '../helpers/plan';
import { emptyLedger, rowsOf } from '../helpers/signin';

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.prepare("DELETE FROM meta WHERE key = 'refold_cursor'").run();
});
afterEach(() => overrideDeps(null));

/** 00:05 UTC of the Sunday after the Thursday of these tests. */
const SUNDAY = TEST_EPOCH + 3 * DAY + 5 * MINUTE;

/** A group with a bill that was changed once, one that was deleted, and one in another currency. */
async function kept(): Promise<{ g: string; ana: Who; bills: string[] }> {
  const { g, ana } = await shared();
  const [a, b, c] = [newId(), newId(), newId()];
  const add = (e: string, more: object = {}) => puts(e, 0, bill(e, [ANA, BO, CY], more), { g });
  const { results } = await apply(ana, [
    add(a),
    add(b, { tot: 700 }),
    add(c, { tot: 900, cur: 'EUR' }),
    puts(a, 1, bill(a, [BO, CY], { tot: 501 }), { g }),
    op('expense.delete', { g, e: b, b: 1 }),
  ]);
  expect(results.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
  return { g, ana, bills: [a, b, c] };
}

/** Runs the sweep until it waits for the next week, and gives its error lines and how many runs it took. */
async function check(
  from = QUIET,
  parts: Parameters<typeof runAt>[2] = {},
): Promise<{ runs: number; lines: unknown[] }> {
  await run("DELETE FROM jobs WHERE id = 'sweep:refold'");
  await queue({ id: 'sweep:refold', kind: 'sweep' });
  const lines: unknown[] = [];
  for (let i = 0; i < 25; i += 1) {
    const { log } = await runAt(from + i * MINUTE, undefined, parts);
    lines.push(...log.errors);
    const job = (await waiting())['sweep:refold'] as { due_at: number; payload: unknown };
    if (job.due_at < from + DAY) continue;
    expect(job).toMatchObject({ due_at: SUNDAY, payload: null });
    return { runs: i + 1, lines };
  }
  throw new Error('the sweep does not end');
}
const alerts = async (): Promise<unknown[]> =>
  (await rowsOf('jobs')).map(({ id }) => id).filter((id) => String(id).startsWith('owner_alert:'));

describe('the weekly look at the balances', () => {
  it('finds nothing in groups that add up', async () => {
    for (let i = 0; i < 3; i += 1) await kept();
    await shared();
    const before = await rowsOf('groups');
    expect(await check()).toEqual({ runs: 5, lines: [] });
    expect(await alerts()).toEqual([]);
    expect(await rowsOf('groups')).toEqual(before);
  });

  it('raises one alert for anything that does not add up, and changes none of it', async () => {
    const wrong: Record<string, (g: string, bills: string[]) => Promise<unknown>> = {
      'a balance': (g) =>
        run(
          "UPDATE groups SET balances = json_set(balances, '$.USD.' || ?2, 5) WHERE id = ?1",
          g,
          BO,
        ),
      'a missing currency': (g) =>
        run("UPDATE groups SET balances = json_remove(balances, '$.EUR') WHERE id = ?1", g),
      'a balance that is no whole number': (g) =>
        run("UPDATE groups SET balances = json_set(balances, '$.USD.x', 0.5) WHERE id = ?1", g),
      'what a bill is worth and the balance with it': async (g, [a = '']) => {
        await run(
          "UPDATE entities SET effect = json_set(effect, '$.USD.' || ?3, 1000, '$.USD.x', -1000) WHERE group_id = ?1 AND id = ?2",
          g,
          a,
          BO,
        );
        const effect = (await stored(g)).entities.find(({ id }) => id === a)?.effect ?? '';
        const { USD } = JSON.parse(effect) as { USD: Record<string, number> };
        await run(
          "UPDATE groups SET balances = json_set(balances, '$.USD', json(?2)) WHERE id = ?1",
          g,
          JSON.stringify(USD),
        );
      },
      'the state of a bill': (g, [a = '']) =>
        run(
          "UPDATE ops SET state = replace(state, '501', '503') WHERE group_id = ?1 AND entity_id = ?2 AND rev = 2",
          g,
          a,
        ),
      'a bill that cannot be read': (g, [a = '']) =>
        run("UPDATE ops SET state = '{}' WHERE group_id = ?1 AND entity_id = ?2 AND rev = 2", g, a),
      'a change in the middle of its history': (g, [a = '']) =>
        run("UPDATE ops SET delta = '{}' WHERE group_id = ?1 AND entity_id = ?2 AND rev = 1", g, a),
      'the last change of a deleted bill': (g, [, b = '']) =>
        run("UPDATE ops SET delta = '{}' WHERE group_id = ?1 AND entity_id = ?2 AND rev = 2", g, b),
      'a history with a gap': (g, [a = '']) =>
        run(
          'UPDATE ops SET prev_seq = NULL WHERE group_id = ?1 AND entity_id = ?2 AND rev = 2',
          g,
          a,
        ),
    };
    for (const [what, change] of Object.entries(wrong)) {
      await emptyLedger();
      const { g, bills } = await kept();
      await change(g, bills);
      const before = await stored(g);
      const { lines } = await check();
      expect(lines, what).toEqual([{ rid: '', name: 'Refold', code: 'refold_mismatch' }]);
      expect(await alerts(), what).toEqual(['owner_alert:refold:2026-10-15']);
      expect(await stored(g), what).toEqual(before);
    }
  });

  /** With these numbers the first four bills are looked into, and one with the last id is not. */
  const FIRST = { rng: { fill: (bytes: Uint8Array): Uint8Array => bytes.fill(0) } };
  const hidden = async (g: string, ana: Who, effect: string): Promise<void> => {
    const e = newId();
    const { results } = await apply(ana, [puts(e, 0, bill(e, [ANA, BO]), { g })]);
    expect(results.map(({ status }) => status)).toEqual([200]);
    await run(
      "INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, effect, updated_at) VALUES (?1, '~', 'expense', 1, 1, 'x', 1, ?2, 5)",
      g,
      effect,
    );
  };

  it('finds nothing in a bill that is worth nothing, wherever it is', async () => {
    const { g, ana } = await kept();
    await hidden(g, ana, '{}');
    expect((await check(QUIET, FIRST)).lines).toEqual([]);
  });

  it('finds money that is missing in a currency although bills and balances agree', async () => {
    const { g, ana } = await kept();
    await hidden(g, ana, `{"USD":{"${BO}":7}}`);
    await run(
      "UPDATE groups SET balances = json_set(balances, '$.USD.' || ?2, (balances ->> ('$.USD.' || ?2)) + 7) WHERE id = ?1",
      g,
      BO,
    );
    expect((await check(QUIET, FIRST)).lines).toHaveLength(1);
    expect(await alerts()).toHaveLength(1);
  });

  it('finds a bill whose worth is no whole number', async () => {
    const { g, ana } = await kept();
    await hidden(g, ana, '{"ZZZ":{"x":0.5}}');
    expect((await check(QUIET, FIRST)).lines).toHaveLength(1);
    expect(await alerts()).toHaveLength(1);
  });

  it('leaves a group whose purge began after its turn came', async () => {
    const { g } = await kept();
    await run(
      'UPDATE groups SET deleted_at = 4, purging_at = 5, balances = \'{"USD":{"x":1}}\' WHERE id = ?1',
      g,
    );
    const now = { g, head: 0, after: '', worth: 0, restarts: 0, sums: {} };
    await queue({ id: 'sweep:refold', kind: 'sweep', payload: { done: [], now } });
    expect((await runAt(QUIET)).log.errors).toEqual([]);
    expect(await alerts()).toEqual([]);
  });

  it('adds up large groups page by page, beyond what a number holds', async () => {
    const { g } = await shared();
    // Pairs of bills that cancel out, the sum of which passes the safe integers on the way.
    const big = Number.MAX_SAFE_INTEGER;
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2400)
      INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, effect, updated_at)
      SELECT ?1, printf('e%05d', i), 'expense', 1, 100 + i, 'o' || i, 100 + i,
        json_object('USD', json_object(?2, CASE WHEN i <= 1200 THEN big ELSE -big END, ?3, CASE WHEN i <= 1200 THEN -big ELSE big END)), 5
      FROM n, (SELECT CAST(?4 AS INTEGER) AS big)`,
      g,
      ANA,
      BO,
      big,
    );
    await run(
      `INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, actor_kind, state, delta, created_at)
      SELECT group_id, last_seq, last_op_id, 'expense.add', 'expense', id, 1, 'account',
        CASE WHEN (effect ->> ('$.USD.' || ?2)) > 0 THEN ?3 ELSE ?4 END, effect, 5
      FROM entities WHERE group_id = ?1`,
      g,
      ANA,
      JSON.stringify(bill(newId(), [BO], { tot: big, pay: [{ s: ANA, a: big }] })),
      JSON.stringify(bill(newId(), [ANA], { tot: big, pay: [{ s: BO, a: big }] })),
    );
    const { runs, lines } = await check();
    // Three pages, and the look that finds no other group.
    expect([runs, lines]).toEqual([4, []]);
    await run(
      "UPDATE groups SET balances = json_set(balances, '$.USD', json(?2)) WHERE id = ?1",
      g,
      JSON.stringify({ [ANA]: 1, [BO]: -1 }),
    );
    expect((await check()).lines).toHaveLength(1);
  });

  it('starts a group again that changed between two pages, and passes over one that does not rest', async () => {
    const { g, ana } = await kept();
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500)
      INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, updated_at)
      SELECT ?1, printf('z%05d', i), 'comment', 1, 1, 'o' || i, 1, 5 FROM n`,
      g,
    );
    await queue({ id: 'sweep:refold', kind: 'sweep' });
    let runs = 0;
    for (; runs < 20; runs += 1) {
      const { log } = await runAt(QUIET + runs * MINUTE);
      expect(log.errors).toEqual([]);
      const job = (await waiting())['sweep:refold'] as { due_at: number };
      if (job.due_at === SUNDAY) break;
      // Everything is right at any time, but never the same.
      const e = newId();
      await apply(ana, [puts(e, 0, bill(e, [ANA, BO]), { g })]);
    }
    expect(runs).toBeLessThan(12);
    expect(await alerts()).toEqual([]);
    expect(await check(QUIET + 2 * HOUR)).toMatchObject({ lines: [] });
  });

  it('takes five groups a week, in turn, and none that is being erased', async () => {
    const groups: string[] = [];
    for (let i = 0; i < 7; i += 1) groups.push((await shared()).g);
    groups.sort();
    const [erased = '', ...rest] = groups;
    await run(
      'UPDATE groups SET deleted_at = 4, purging_at = 5, balances = \'{"USD":{"x":1}}\' WHERE id = ?1',
      erased,
    );
    const cursor = async (): Promise<unknown> =>
      (await rowsOf('meta')).find(({ key }) => key === 'refold_cursor')?.['value'];
    expect(await check()).toEqual({ runs: 5, lines: [] });
    expect(await cursor()).toBe(rest[4]);
    // Five more: the last one, then again from the first.
    expect(await check()).toEqual({ runs: 5, lines: [] });
    expect(await cursor()).toBe(rest[3]);
    expect(await alerts()).toEqual([]);
  });

  it('has nothing to do without groups', async () => {
    expect(await check()).toEqual({ runs: 1, lines: [] });
  });
});
