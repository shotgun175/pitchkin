import { beforeAll, describe, expect, it } from 'vitest';
import type { OpRow } from '../src/rows';
import { addGroups, op, read, run } from './ledger';

const NO_LIMIT = 10_000_000;
/** What each op of these tests stores: 100 bytes in 3 columns, most of them in letters of 3 bytes. */
const HEAVY = {
  state: `{"a":"${'\u{20AC}'.repeat(20)}"}`,
  patch: '{"b":1234567}',
  delta: `{"c":"${'x'.repeat(11)}"}`,
};

/** The bytes a statement handed over in the columns that hold JSON. */
const bytesOf = (rows: OpRow[]): number =>
  rows.reduce(
    (sum, { state, patch, delta }) =>
      sum + new TextEncoder().encode(`${state}${patch ?? ''}${delta ?? ''}`).byteLength,
    0,
  );
const seqs = (rows: OpRow[]): number[] => rows.map(({ seq }) => seq);

describe('a page of ops', () => {
  beforeAll(async () => {
    await addGroups('a', 'b');
    // Ten ops of a, each the current one of an entity of its own but the last, and five of b.
    const chained = { entity_id: 'a-e-9', rev: 2, prev_seq: 9 };
    await run('insertOps', [
      ...Array.from({ length: 10 }, (_, i) =>
        op('a', i + 1, { ...HEAVY, ...(i === 9 ? chained : {}) }),
      ),
      ...Array.from({ length: 5 }, (_, i) => op('b', i + 1, { state: '{}' })),
    ]);
    await run(
      'insertEntities',
      Array.from({ length: 9 }, (_, i) => ({
        group_id: 'a',
        id: `a-e-${i + 1}`,
        kind: 'expense',
        rev: 1,
        last_seq: i === 8 ? 10 : i + 1,
        last_op_id: 'x',
        created_seq: i + 1,
        deleted: 0,
        updated_at: 1,
      })),
    );
  });

  const list = [
    { g: 'a', lo: 2, hi: 10 },
    { g: 'b', lo: 0, hi: 5 },
  ];
  /** Each statement, what it gives without a limit, and its parameters before that limit. */
  const PAGES = [
    ['pull', [3, 4, 5, 6, 7, 8, 9, 10, 1, 2, 3, 4, 5], [list, 300]],
    ['bootstrapPage', [1, 2, 3, 4, 5, 6, 7, 8, 10], ['a', '', 300]],
    ['historyPage', [9, 8, 7, 6, 5, 4, 3, 2, 1], ['a', 10, 300]],
  ] as const;

  it.each(PAGES)('of %s ends with the op that passes the bytes', async (name, all, params) => {
    expect(bytesOf(await read<OpRow>(name, ...params, 0))).toBe(100);
    const page = async (bytes: number): Promise<number[]> =>
      seqs(await read<OpRow>(name, ...params, bytes));
    expect(await page(NO_LIMIT)).toEqual(all);
    // The last op it gives is the first that is too much, so that a reader knows there are more.
    expect(await page(0)).toEqual(all.slice(0, 1));
    expect(await page(99)).toEqual(all.slice(0, 1));
    expect(await page(100)).toEqual(all.slice(0, 2));
    expect(await page(399)).toEqual(all.slice(0, 4));
    expect(await page(400)).toEqual(all.slice(0, 5));
    // It has the columns of an op and none beside them.
    const [first] = await read<OpRow>(name, ...params, NO_LIMIT);
    const [whole] = await read<OpRow>('opsAt', [{ g: 'a', s: first?.seq }]);
    expect(first).toEqual(whole);
  });

  it('of the latest ops still has the one of the settings, after all others', async () => {
    const latest = async (bytes: number): Promise<number[]> =>
      seqs(await read<OpRow>('recentOps', 'a', 4, 2, bytes));
    expect(await latest(NO_LIMIT)).toEqual([10, 9, 8, 7, 2]);
    expect(await latest(0)).toEqual([10, 2]);
    expect(await latest(100)).toEqual([10, 9, 2]);
    const [first, ...rest] = await read<OpRow>('recentOps', 'a', 4, 2, NO_LIMIT);
    const whole = await read<OpRow>('opsAt', [
      { g: 'a', s: 10 },
      { g: 'a', s: 2 },
    ]);
    expect([first, rest.at(-1)]).toEqual(whole);
  });

  it('of what happened since has the ops next to the bases and the current op of each', async () => {
    const chains = [
      { g: 'a', s: 10, b: 0 },
      { g: 'a', s: 3, b: 0 },
      { g: 'a', s: 4, b: 0 },
    ];
    const since = async (bytes: number): Promise<number[]> =>
      seqs(await read<OpRow>('sinceBase', chains, bytes)).sort((a, b) => a - b);
    expect(await since(NO_LIMIT)).toEqual([3, 4, 9, 10]);
    expect(await since(200)).toEqual([3, 4, 9, 10]);
    // Of the first revisions 3 and 4 fit; 10 comes as the current op.
    expect(await since(199)).toEqual([3, 4, 10]);
    expect(await since(0)).toEqual([3, 4, 10]);
  });
});
