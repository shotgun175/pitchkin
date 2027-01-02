import { beforeAll, describe, expect, it } from 'vitest';
import type { OpRow } from '../src/rows';
import { HOT_STATEMENTS } from '../src/statements';
import { addGroups, op, run, sql } from './ledger';

/**
 * The four page reads in the plain form: they read a whole page and then cut it where its bytes pass
 * the limit. Whatever these give, the real ones have to give, row by row.
 */
const PLAIN = {
  pull: `SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at
FROM (
  SELECT *, sum(octet_length(state) + coalesce(octet_length(patch), 0)
    + coalesce(octet_length(delta), 0)) OVER (ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS before
  FROM (
    SELECT o.* FROM json_each(?1) AS c CROSS JOIN ops AS o
      ON o.group_id = c.value->>'g' AND o.seq > c.value->>'lo' AND o.seq <= c.value->>'hi'
    LIMIT ?2))
WHERE coalesce(before, 0) <= ?3`,
  bootstrapPage: `SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at
FROM (
  SELECT *, sum(octet_length(state) + coalesce(octet_length(patch), 0)
    + coalesce(octet_length(delta), 0)) OVER (ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS before
  FROM (
    SELECT o.* FROM entities e JOIN ops o ON o.group_id = e.group_id AND o.seq = e.last_seq
    WHERE e.group_id = ?1 AND e.id > ?2 ORDER BY e.id LIMIT ?3))
WHERE coalesce(before, 0) <= ?4`,
  recentOps: `WITH latest AS (SELECT * FROM ops WHERE group_id = ?1 ORDER BY seq DESC LIMIT ?2)
SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at
FROM (
  SELECT *, sum(octet_length(state) + coalesce(octet_length(patch), 0)
    + coalesce(octet_length(delta), 0)) OVER (ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS before
  FROM latest)
WHERE coalesce(before, 0) <= ?4
UNION ALL
SELECT * FROM ops WHERE group_id = ?1 AND seq = ?3`,
  historyPage: `SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at
FROM (
  SELECT *, sum(octet_length(state) + coalesce(octet_length(patch), 0)
    + coalesce(octet_length(delta), 0)) OVER (ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS before
  FROM (SELECT * FROM ops WHERE group_id = ?1 AND seq < ?2 ORDER BY seq DESC LIMIT ?3))
WHERE coalesce(before, 0) <= ?4`,
};
type PageRead = keyof typeof PLAIN;
type Value = string | number;

/** Whole numbers from a seed, below a number. The same seed gives the same numbers. */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

/** The bytes of an op that count for a page. */
const bytesOf = ({ state, patch, delta }: OpRow): number =>
  new TextEncoder().encode(`${state}${patch ?? ''}${delta ?? ''}`).byteLength;

/** Text whose letters take 1 to 4 bytes. */
const LETTERS = ['x', '\u{DF}', '\u{20AC}', '\u{1F600}'];

describe('a page that stops at its byte limit', () => {
  const pick = numbers(7);
  const text = (): string =>
    Array.from({ length: pick(12) }, () => LETTERS[pick(LETTERS.length)]).join('');
  /** Groups by id, with the number of their ops. The first has none. */
  const heads = new Map<string, number>();

  beforeAll(async () => {
    for (let i = 0; i < 12; i += 1) heads.set(`g${i}`, i === 0 ? 0 : 1 + pick(14));
    await addGroups(...heads.keys());
    for (const [g, head] of heads) {
      if (head === 0) continue;
      // The same ids in every group, in an order that is not that of the seqs, some changed again.
      const last = new Map<string, { seq: number; rev: number }>();
      const ops = Array.from({ length: head }, (_, i) => {
        const entity_id = `e${pick(9)}`;
        const before = last.get(entity_id);
        const rev = (before?.rev ?? 0) + 1;
        last.set(entity_id, { seq: i + 1, rev });
        return op(g, i + 1, {
          entity_id,
          rev,
          prev_seq: before?.seq ?? null,
          state: JSON.stringify({ t: text() }),
          patch: pick(2) === 0 ? null : JSON.stringify({ p: text() }),
          delta: pick(3) === 0 ? JSON.stringify({ d: text() }) : null,
        });
      });
      await run('insertOps', ops);
      await run(
        'insertEntities',
        [...last].map(([id, { seq, rev }]) => ({
          group_id: g,
          id,
          kind: 'expense',
          rev,
          last_seq: seq,
          last_op_id: `${g}-op-${seq}`,
          created_seq: seq,
          deleted: 0,
          updated_at: 1,
        })),
      );
    }
  });

  /** Lists of groups with something to pull, in any order, from any seq up to any later one. */
  function wants(): string {
    const list = [...heads].flatMap(([g, head]) => {
      const [lo, order] = [pick(head + 1), pick(1_000)];
      const hi = lo + 1 + pick(head + 1);
      return pick(3) === 0 || hi > head ? [] : [{ g, lo, hi, order }];
    });
    return JSON.stringify(list.sort((a, b) => a.order - b.order));
  }

  /** What each read is asked for, but for the bytes. */
  function asked(name: PageRead): Value[][] {
    if (name === 'pull')
      return Array.from({ length: 30 }, () => [wants(), 1 + pick(40)]).concat([['[]', 300]]);
    return [...heads].flatMap(([g, head]) => {
      if (name === 'bootstrapPage')
        return ['', 'e3', 'e4x', 'z'].map((after) => [g, after, 1 + pick(12)]);
      // The settings are one of the latest ops, an older one, or, in a group that is erased, gone.
      if (name === 'recentOps') return [1, head, head + 9].map((seq) => [g, 1 + pick(12), seq]);
      return [1, 1 + pick(head + 1), head + 1, head + 9].map((seq) => [g, seq, 1 + pick(12)]);
    });
  }

  it.each(Object.keys(PLAIN) as PageRead[])(
    'of %s gives the rows of the plain form',
    async (name) => {
      let compared = 0;
      for (const params of asked(name)) {
        const all = (await sql<OpRow>(PLAIN[name], ...params, 10_000_000)).results;
        // A byte below, at and above each sum there is, where a page may end.
        const edges = new Set([0]);
        let sum = 0;
        for (const row of all) {
          sum += bytesOf(row);
          for (const edge of [sum - 1, sum, sum + 1]) edges.add(edge);
        }
        for (const edge of edges) {
          const plain = await sql<OpRow>(PLAIN[name], ...params, edge);
          const page = await sql<OpRow>(HOT_STATEMENTS[name], ...params, edge);
          expect(page.results, JSON.stringify([params, edge])).toEqual(plain.results);
          compared += plain.results.length > 0 ? 1 : 0;
        }
      }
      expect(compared).toBeGreaterThan(200);
    },
  );
});

describe('what a page reads', () => {
  const PAGE = 524_288;
  /** The rows D1 counts for a page of 300 of a group, and how many ops are on it. */
  async function cost(name: PageRead, g: string): Promise<[ops: number, rows: number]> {
    const params: Record<PageRead, Value[]> = {
      pull: [JSON.stringify([{ g, lo: 0, hi: 400 }]), 300],
      bootstrapPage: [g, '', 300],
      recentOps: [g, 300, 1],
      historyPage: [g, 401, 300],
    };
    const { results, meta } = await sql(HOT_STATEMENTS[name], ...params[name], PAGE);
    return [results.length, meta.rows_read];
  }

  beforeAll(async () => {
    await addGroups('light', 'heavy');
    for (const [g, letters] of [
      ['light', 10],
      ['heavy', 60_000],
    ] as const) {
      await sql(
        `WITH RECURSIVE n (seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < 400)
        INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, actor_kind, state, created_at)
        SELECT ?1, seq, ?1 || seq, 'comment.add', 'comment', printf('e%05d', seq), 1, 'guest',
          json_object('t', replace(hex(zeroblob(?2)), '00', 'x')), 1 FROM n`,
        g,
        letters,
      );
      await sql(
        `INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, deleted, updated_at)
        SELECT group_id, entity_id, 'comment', 1, seq, op_id, seq, 0, 1 FROM ops WHERE group_id = ?1`,
        g,
      );
    }
  });

  it.each([
    ['pull', 2],
    ['bootstrapPage', 3],
    ['recentOps', 2],
    ['historyPage', 2],
  ] as const)(
    'is, for %s, %i rows for each op on it and next to nothing else',
    async (name, each) => {
      for (const g of ['light', 'heavy']) {
        const [ops, rows] = await cost(name, g);
        // Nine ops of 60,000 bytes: the last is the one that passes the limit.
        const most = g === 'light' ? 300 : 9;
        expect(ops).toBe(name === 'recentOps' ? most + 1 : most);
        expect(rows).toBeLessThanOrEqual(each * most + 4);
      }
    },
  );
});
