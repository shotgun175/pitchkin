import { env } from 'cloudflare:workers';
import {
  deltaOf,
  MAX_AMOUNT,
  MAX_GROUP_SEATS,
  MAX_STATE_BYTES,
  newEntityId,
  SYNC_LIMITS,
  utf8Length,
  type BootstrapReply,
  type HistoryReply,
  type OpRecord,
  type SyncReply,
} from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import type { Db, StmtResult } from '../../src/ports/db';
import { apply, person, type Who } from '../helpers/apply';
import { ledger } from '../helpers/db';
import { adds, bill, creates, puts, seatNo } from '../helpers/plan';
import { askBoot, askHistory, boot, fillThings, history } from '../helpers/reads';
import { given, log, post, sync } from '../helpers/sync';

const rng = seededRng(31);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** The most bytes a state may have, and what is around the text of these. */
const [STATE, AROUND] = [65_536, 60] as const;
const PAGE = 524_288;

/** A ledger that keeps how many bytes of ops each statement handed over. */
function weighing(): { db: () => CountingDb; bytes: number[] } {
  const inner = ledger();
  const bytes: number[] = [];
  const weigh = (result: StmtResult): StmtResult => {
    const texts = result.rows.map(
      ({ state, patch, delta }) =>
        `${(state as string | undefined) ?? ''}${(patch as string | null | undefined) ?? ''}${(delta as string | null | undefined) ?? ''}`,
    );
    bytes.push(new TextEncoder().encode(texts.join('')).byteLength);
    return result;
  };
  const db: Db = {
    ...inner,
    run: async (sql, ...params) => weigh(await inner.run(sql, ...params)),
    batch: async (stmts) => (await inner.batch(stmts)).map(weigh),
  };
  return { db: () => new CountingDb(db), bytes };
}

describe('things as large as they can be', () => {
  /** Ana's group with seqs 4 to 303 filled that way. */
  async function heavy(): Promise<{ g: string; ana: Who }> {
    const [g, ana] = [newId(), await person()];
    await apply(ana, [{ ...creates(g), id: newId() }]);
    await fillThings(g, 303, STATE - AROUND);
    return { g, ana };
  }

  it('reach a new phone and one that was away, 300 of them, and never more than a page and one op at once', async () => {
    const { g, ana } = await heavy();
    const { db, bytes } = weighing();
    const seen = new Set<number>();
    let requests = 0;
    const next = (): void => {
      requests += 1;
      if (requests > 80) throw new Error('no end');
      given({ db: db() });
    };
    for (let after: string | null | undefined; after !== null;) {
      next();
      const page = await boot(ana, g, after);
      expect(page.ops.length).toBeGreaterThan(0);
      for (const { seq } of page.ops) seen.add(seq);
      ({ after } = page);
    }
    expect(seen.size).toBe(300);

    let cursor = 3;
    for (let more = true; more;) {
      next();
      const { ops, more: left } = await sync(ana, { cursors: { [g]: cursor } });
      expect(ops[0]?.seq).toBe(cursor + 1);
      cursor = ops.at(-1)?.seq ?? 0;
      more = left;
    }
    expect(cursor).toBe(303);
    next();
    expect((await history(ana, g, 303)).more).toBe(true);
    // The first page of a group also brings the latest ops, which have a limit of their own.
    expect(Math.max(...bytes)).toBeLessThanOrEqual(PAGE + STATE);
    expect(Math.max(...bytes)).toBeGreaterThan(PAGE);
  }, 120_000);

  it('are answered with no more than 256 KB of conflicts and one op', async () => {
    const [g, ana, one, two] = [newId(), await person(), newId(), newId()];
    const names = [adds(seatNo(1), 'Bo', { g })];
    const made = [one, two].map((e) => puts(e, 0, bill(e, [seatNo(0)]), { g }));
    await apply(ana, [{ ...creates(g), id: newId() }, ...names, ...made]);
    // 40 later revisions of each bill, all of them as large as they can be.
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        `WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 79)
        INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind, state, created_at)
        SELECT ?1, 7 + i, ?1 || i, 'expense.put', 'expense', CASE i % 2 WHEN 0 THEN ?2 ELSE ?3 END, 2 + i / 2,
          5 + i, 'guest', json_object('n', replace(hex(zeroblob(?4)), '00', 'x')), 1 FROM n`,
      ).bind(g, one, two, STATE - AROUND),
      env.LEDGER.prepare(
        `UPDATE entities SET rev = 41, last_seq = CASE id WHEN ?2 THEN 85 ELSE 86 END, last_op_id = 'x'
        WHERE group_id = ?1`,
      ).bind(g, one),
      env.LEDGER.prepare('UPDATE groups SET head_seq = 86 WHERE id = ?1').bind(g),
    ]);
    const { db, bytes } = weighing();
    given({ db: db() });
    const late = [one, two].map((e) => puts(e, 1, bill(e, [seatNo(0)]), { g }));
    const reply = await post(ana, { ops: late, cursors: { [g]: 86 } });
    const text = await reply.text();
    expect(new TextEncoder().encode(text).byteLength).toBeLessThan(262_144 + 5_000);
    if (reply.status !== 200) throw new Error(text + JSON.stringify(log.errors));
    const { results } = JSON.parse(text) as SyncReply;
    expect(results).toMatchObject([
      { code: 'conflict', head: { seq: 85 }, more: 1 },
      { code: 'busy' },
    ]);
    // Those next to the base, where a phone looks for an op of its own.
    const { since } = results[0] as { since: OpRecord[] };
    expect(since.map(({ rev, seq }) => [rev, seq])).toEqual([
      [2, 7],
      [3, 9],
    ]);
    // What it reads to find that out is bounded as well: 2 current ops, and one that passes the limit.
    expect(Math.max(...bytes)).toBeLessThanOrEqual(262_144 + 3 * STATE);
  });
});

describe('the largest op there can be', () => {
  /**
   * A state of as many bytes as one may have, a patch that sets all of it, and a delta that moves every
   * name of a group in the old currency and in the new one.
   */
  function largest(): { state: string; patch: string; delta: string } {
    const state = JSON.stringify({ n: 'x'.repeat(MAX_STATE_BYTES - '{"n":""}'.length) });
    const names = Array.from({ length: MAX_GROUP_SEATS }, (_, i) => [seatNo(i), MAX_AMOUNT]);
    const all = Object.fromEntries(names) as Record<string, number>;
    const delta = JSON.stringify(deltaOf({ USD: all }, { EUR: all }));
    // A patch also names what it takes away.
    const patch = `${state.slice(0, -1)}${',"defSplit":null'.repeat(12)}}`;
    return { state, patch, delta };
  }

  it('leaves room on a page of each of the four reads for the op after it', async () => {
    const { state, patch, delta } = largest();
    expect(utf8Length(state)).toBe(MAX_STATE_BYTES);
    const size = utf8Length(`${state}${patch}${delta}`);
    expect(size).toBeGreaterThan(2 * MAX_STATE_BYTES);
    for (const bytes of [SYNC_LIMITS.pageBytes, SYNC_LIMITS.recentBytes])
      expect(size).toBeLessThan(bytes);

    // One is the first and one the last, so each read starts with one, and none ends there.
    const [g, ana] = [newId(), await person()];
    await apply(ana, [{ ...creates(g), id: newId() }]);
    await fillThings(g, 6);
    await env.LEDGER.prepare(
      'UPDATE ops SET state = ?2, patch = ?3, delta = ?4 WHERE group_id = ?1 AND seq IN (4, 6)',
    )
      .bind(g, state, patch, delta)
      .run();
    const texts = await Promise.all([
      post(ana, { cursors: { [g]: 3 } }),
      askBoot(ana, g),
      askHistory(ana, g, 7),
    ]);
    const [pulled, loaded, older] = (await Promise.all(texts.map((text) => text.json()))) as [
      SyncReply,
      BootstrapReply,
      HistoryReply,
    ];
    const seqs = (ops: OpRecord[] = []): number[] => ops.map(({ seq }) => seq);
    expect([seqs(pulled.ops), pulled.more]).toEqual([[4, 5, 6], false]);
    expect([seqs(loaded.ops), loaded.after]).toEqual([[4, 5, 6], null]);
    expect(seqs(loaded.first?.recent).slice(0, 2)).toEqual([6, 5]);
    expect(seqs(older.ops).slice(0, 2)).toEqual([6, 5]);
  });
});
