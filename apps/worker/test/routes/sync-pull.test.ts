import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { newEntityId, type OpRecord } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import type { StmtResult } from '../../src/ports/db';
import { pullPage } from '../../src/sync/pull';
import { ctxOf, person, stored, type Who } from '../helpers/apply';
import { ledger } from '../helpers/db';
import { problemOf } from '../helpers/request';
import { creates } from '../helpers/plan';
import { fill, given, log, post, rowIn, sync } from '../helpers/sync';

const rng = seededRng(11);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** Some groups of one account, each with ops up to a seq, sorted by id. */
async function groupsOf(ana: Who, ...heads: number[]): Promise<string[]> {
  const ids = heads.map(newId).sort();
  for (const [i, g] of ids.entries()) {
    await sync(ana, { ops: [{ ...creates(g), id: newId() }] });
    if ((heads[i] ?? 0) > 3) await fill(g, heads[i] ?? 0);
  }
  return ids;
}

/** The place of each op: its group and its seq. */
const places = (ops: readonly OpRecord[]): [string, number][] =>
  ops.map(({ group_id, seq }) => [group_id, seq]);

describe('a pull', () => {
  it('brings 900 ops of 4 groups in 3 pages of 300, in order', async () => {
    const ana = await person();
    const heads = [103, 403, 53, 353];
    const ids = await groupsOf(ana, ...heads);
    const cursors = Object.fromEntries(ids.map((g) => [g, 3]));
    const pages: [string, number][][] = [];
    for (let more = true; more;) {
      const reply = await sync(ana, { cursors });
      for (const { group_id, seq } of reply.ops) cursors[group_id] = seq;
      pages.push(places(reply.ops));
      ({ more } = reply);
    }
    expect(pages.map((page) => page.length)).toEqual([300, 300, 300]);
    expect(pages.flat()).toEqual(
      ids.flatMap((g, i) =>
        Array.from({ length: (heads[i] ?? 0) - 3 }, (_, n): [string, number] => [g, n + 4]),
      ),
    );
    expect((await sync(ana, { cursors })).ops).toEqual([]);
  });

  it('goes on from 2,000 behind, and starts over from 2,001, without a cursor or ahead', async () => {
    const ana = await person();
    const [near, far, none, ahead] = (await groupsOf(ana, 2_010, 2_010, 5, 5)) as [
      string,
      string,
      string,
      string,
    ];
    const cursors = { [near]: 10, [far]: 9, [ahead]: 6 };
    const reply = await sync(ana, { cursors });
    expect(rowIn(reply, near)).not.toHaveProperty('boot');
    for (const g of [far, none, ahead]) expect(rowIn(reply, g)).toMatchObject({ boot: 1 });
    expect(new Set(reply.ops.map(({ group_id }) => group_id))).toEqual(new Set([near]));
    expect([reply.ops.length, reply.more]).toEqual([300, true]);
  });

  it('stops before 512 KB of text, but never before its first op', async () => {
    const ana = await person();
    const [g] = (await groupsOf(ana, 3)) as [string];
    // Nine of these pass the limit, and the last alone does.
    await fill(g, 13, 60_000);
    await fill(g, 14, 600_000);
    await fill(g, 15);
    const page = async (at: number): Promise<[number[], boolean]> => {
      const { ops, more } = await sync(ana, { cursors: { [g]: at } });
      return [ops.map(({ seq }) => seq), more];
    };
    expect(await page(3)).toEqual([[4, 5, 6, 7, 8, 9, 10, 11], true]);
    expect(await page(11)).toEqual([[12, 13], true]);
    expect(await page(13)).toEqual([[14], true]);
    expect(await page(14)).toEqual([[15], false]);
  });

  it('counts bytes, not letters, and passes on what is stored as it is', async () => {
    const ana = await person();
    const [g] = (await groupsOf(ana, 3)) as [string];
    const state = `{"on":"${newId()}",  "text":"${'\u{20ac}'.repeat(100)}\\u2028\\"","n":1.50}`;
    await fill(g, 5);
    await env.LEDGER.prepare(
      'UPDATE ops SET state = ?2, patch = ?3, delta = ?4 WHERE group_id = ?1 AND seq = 4',
    )
      .bind(g, state, '{"p":1}', '{"USD":{}}')
      .run();
    const ctx = ctxOf(ana);
    const wants = [{ g, lo: 3, hi: 5 }];
    const size = new TextEncoder().encode(`${state}{"p":1}{"USD":{}}`).byteLength;
    const all = await pullPage(ctx, wants, { rows: 300, bytes: 10_000 });
    expect(all).toMatchObject({ rows: 2, more: false });
    expect(all.text).toContain(state);
    expect(JSON.parse(all.text)).toEqual((await stored(g)).ops.slice(3));
    const { state: next } = (await stored(g)).ops[4] ?? {};
    const two = size + JSON.stringify(next).length;
    expect(await pullPage(ctx, wants, { rows: 300, bytes: two })).toMatchObject({ rows: 2 });
    expect(await pullPage(ctx, wants, { rows: 300, bytes: two - 1 })).toMatchObject({
      rows: 1,
      more: true,
    });
    expect(await pullPage(ctx, wants, { rows: 1, bytes: 10_000 })).toMatchObject({
      rows: 1,
      more: true,
    });
  });

  it('reads nothing when nothing is wanted', async () => {
    const ctx = ctxOf(await person());
    expect(await pullPage(ctx, [])).toEqual({
      text: '[]',
      rows: 0,
      rowsRead: 0,
      more: false,
    });
    expect(ctx.deps.db.usage.queries).toBe(0);
  });

  it.each<[string, (rows: StmtResult['rows']) => StmtResult['rows']]>([
    ['swapped', ([a, b, ...rest]) => [b ?? {}, a ?? {}, ...rest]],
    ['a gap', ([a, , ...rest]) => [a ?? {}, ...rest]],
    ['a missing first', (rows) => rows.slice(1)],
    ['a missing last', (rows) => rows.slice(0, -1)],
    ['the same twice', ([a, , ...rest]) => [a ?? {}, a ?? {}, ...rest]],
    ['another group', ([a, ...rest]) => [{ ...a, group_id: 'other' }, ...rest]],
  ])('fails rather than hand out a log with a hole: %s', async (_name, broken) => {
    const ana = await person();
    const [g] = (await groupsOf(ana, 9)) as [string];
    const inner = ledger();
    const run: typeof inner.run = async (sql, ...params) => {
      const result = await inner.run(sql, ...params);
      return sql === HOT_STATEMENTS.pull ? { ...result, rows: broken(result.rows) } : result;
    };
    given({ db: new CountingDb({ ...inner, run }) });
    const response = await post(ana, { cursors: { [g]: 3 } });
    expect((await problemOf(response)).slice(0, 2)).toEqual([500, 'internal']);
    expect(log.errors).toEqual([{ rid: '', name: 'InternalError', code: 'pull_order' }]);
  });
});
