import { describe, expect, it } from 'vitest';
import {
  ExpenseStateSchema,
  MAX_ITEM_LINES,
  SplitSchema,
  TombstoneSchema,
} from '../../src/schemas/expense';
import { parseWith } from '../../src/schemas/issues';

const [S1, S2, S3] = ['s000000001', 's000000002', 's000000003'] as const;
const LINE = 'n000000001';

const BILL = {
  d: 'Dinner at the lake',
  date: '2026-10-15',
  cat: 'food.eating_out',
  cur: 'USD',
  exp: 2,
  tot: 1000,
  ref: 0,
  pay: [{ s: S1, a: 1000 }],
  split: { m: 'equal', in: { seats: [S1, S2, S3] } },
  owed: { [S1]: 333, [S2]: 334, [S3]: 333 },
  eng: 1,
};

const NET_ROW = {
  ...BILL,
  tot: -1500,
  pay: [],
  owed: {},
  split: { m: 'net', in: { [S1]: 1500, [S2]: -1500 } },
};

const ITEMIZED = {
  ...BILL,
  split: { m: 'items', in: null },
  items: {
    lines: [
      {
        id: LINE,
        name: 'Pizza',
        a: 1000,
        qty: 1000,
        kind: 'item',
        alloc: 'claims',
        taxable: 1,
        claims: { [S1]: 1 },
      },
    ],
    claimOpen: 1,
  },
};

/** The issues a state gets, or [] when it passes. */
const issuesOf = (input: unknown): unknown => {
  const result = parseWith(ExpenseStateSchema, input);
  return result.ok ? [] : result.issues;
};

describe('the expense state (spec 7.6, 7.8)', () => {
  it('accepts a bill and normalizes its typed text', () => {
    expect(
      parseWith(ExpenseStateSchema, {
        ...BILL,
        d: '  Dinner   at the lake ',
        notes: 'Paid  cash\r\nthanks',
      }),
    ).toEqual({
      ok: true,
      value: { ...BILL, notes: 'Paid  cash\nthanks' },
    });
  });

  it('accepts the input shape of every split method', () => {
    const splits = [
      { m: 'exact', in: { [S1]: 500, [S2]: 500 } },
      { m: 'percent', in: { [S1]: 6000, [S2]: 4000 } },
      { m: 'shares', in: { [S1]: 2000, [S2]: 1000 } },
      { m: 'adjust', in: { seats: [S1, S2], adj: { [S1]: 1000 } } },
    ];
    for (const split of splits) expect(issuesOf({ ...BILL, split }), split.m).toEqual([]);
    expect(issuesOf(ITEMIZED)).toEqual([]);
    expect(issuesOf(NET_ROW)).toEqual([]);
  });

  it('caps the weight of a claim like the weight of a share', () => {
    const claiming = (weight: number): unknown => ({
      ...ITEMIZED,
      items: {
        ...ITEMIZED.items,
        lines: ITEMIZED.items.lines.map((entry) => ({ ...entry, claims: { [S1]: weight } })),
      },
    });
    expect(issuesOf(claiming(1_000_000_000))).toEqual([]);
    expect(issuesOf(claiming(1_000_000_001))).toEqual([
      { path: `items.lines.0.claims.${S1}`, code: 'amount' },
    ]);
  });

  it('refuses an unknown method at split.m', () => {
    expect(issuesOf({ ...BILL, split: { m: 'thirds', in: {} } })).toEqual([
      { path: 'split.m', code: 'split_method' },
    ]);
  });

  it('checks exp against the pinned currency table', () => {
    expect(issuesOf({ ...BILL, exp: 3 })).toEqual([{ path: 'exp', code: 'exponent' }]);
    expect(issuesOf({ ...BILL, cur: 'XAU' })).toEqual([
      { path: 'cur', code: 'currency' },
      { path: 'exp', code: 'exponent' },
    ]);
    expect(issuesOf({ ...BILL, cur: 'JPY', exp: 0 })).toEqual([]);
  });

  it('refuses a total of zero or below, except a signed net row that is not zero (R11)', () => {
    expect(issuesOf({ ...BILL, tot: 0 })).toEqual([{ path: 'tot', code: 'total' }]);
    expect(issuesOf({ ...BILL, tot: -5 })).toEqual([{ path: 'tot', code: 'total' }]);
    expect(issuesOf({ ...NET_ROW, tot: 0 })).toEqual([{ path: 'tot', code: 'total' }]);
  });

  it('needs at least one payer on every bill but a net row, and each payer once', () => {
    expect(issuesOf({ ...BILL, pay: [] })).toEqual([{ path: 'pay', code: 'invalid' }]);
    expect(
      issuesOf({
        ...BILL,
        pay: [
          { s: S1, a: 500 },
          { s: S1, a: 500 },
        ],
      }),
    ).toEqual([{ path: 'pay', code: 'duplicate' }]);
    expect(issuesOf({ ...NET_ROW, pay: [{ s: S1, a: 1 }] })).toEqual([
      { path: 'pay', code: 'invalid' },
    ]);
    expect(issuesOf({ ...NET_ROW, owed: { [S1]: 1 } })).toEqual([
      { path: 'owed', code: 'invalid' },
    ]);
    expect(issuesOf({ ...NET_ROW, ref: 1 })).toEqual([{ path: 'ref', code: 'invalid' }]);
  });

  it('refuses an owed amount below zero, naming the seat (R11)', () => {
    expect(issuesOf({ ...BILL, owed: { [S1]: -1, [S2]: 334, [S3]: 333 } })).toEqual([
      { path: `owed.${S1}`, code: 'owed_negative' },
    ]);
  });

  it('puts item lines on itemized bills and on nothing else', () => {
    expect(issuesOf({ ...BILL, items: ITEMIZED.items })).toEqual([
      { path: 'items', code: 'invalid' },
    ]);
    expect(issuesOf({ ...ITEMIZED, items: undefined })).toEqual([{ path: 'items', code: 'type' }]);
    const withoutItems: Record<string, unknown> = { ...ITEMIZED };
    delete withoutItems['items'];
    expect(issuesOf(withoutItems)).toEqual([{ path: 'items', code: 'invalid' }]);
    expect(
      issuesOf({
        ...ITEMIZED,
        items: { ...ITEMIZED.items, lines: [{ ...ITEMIZED.items.lines[0], kind: 'gift' }] },
      }),
    ).toEqual([{ path: 'items.lines.0.kind', code: 'enum' }]);
  });

  it('takes at most 200 item lines, twice what a scan can bring, and reads none of a longer list', () => {
    const linesOf = (n: number): unknown[] =>
      Array.from({ length: n }, (_, index) => ({
        ...ITEMIZED.items.lines[0],
        id: `n${String(index).padStart(9, '0')}`,
      }));
    const itemized = (lines: unknown[]): unknown => ({
      ...ITEMIZED,
      items: { ...ITEMIZED.items, lines },
    });
    const converted = (items0: unknown[]): unknown => ({
      ...BILL,
      fx: {
        cur0: 'USD',
        tot0: 1,
        split0: { m: 'items', in: null },
        rate: '1',
        day: '2026-10-15',
        items0,
      },
    });
    expect(MAX_ITEM_LINES).toBe(200);
    for (const [path, state] of [
      ['items.lines', itemized],
      ['fx.items0', converted],
    ] as const) {
      expect(issuesOf(state(linesOf(200))), path).toEqual([]);
      expect(issuesOf(state(linesOf(201))), path).toEqual([{ path, code: 'too_long' }]);
      expect(issuesOf(state(Array(201).fill('x'))), path).toEqual([{ path, code: 'too_long' }]);
      expect(issuesOf(state([])), path).toEqual([{ path, code: 'empty' }]);
    }
  });

  it('refuses unknown keys, unknown categories, impossible days and text that is empty or too long', () => {
    expect(issuesOf({ ...BILL, extra: 1 })).toEqual([{ path: '', code: 'unknown_key' }]);
    expect(issuesOf({ ...BILL, cat: 'food.pizza' })).toEqual([{ path: 'cat', code: 'category' }]);
    expect(issuesOf({ ...BILL, date: '2026-02-30' })).toEqual([{ path: 'date', code: 'date' }]);
    expect(issuesOf({ ...BILL, d: 'x'.repeat(121) })).toEqual([{ path: 'd', code: 'too_long' }]);
    expect(issuesOf({ ...BILL, d: ' \u{200B} ' })).toEqual([{ path: 'd', code: 'name_invalid' }]);
    expect(issuesOf({ ...BILL, eng: 2 })).toEqual([{ path: 'eng', code: 'engine_version' }]);
  });
});

describe('split inputs (spec 7.8)', () => {
  const issuesOfSplit = (input: unknown): unknown => {
    const result = parseWith(SplitSchema, input);
    return result.ok ? [] : result.issues;
  };

  it('needs different seats in equal and adjust splits', () => {
    expect(issuesOfSplit({ m: 'equal', in: { seats: [S1, S1] } })).toEqual([
      { path: 'in.seats', code: 'duplicate' },
    ]);
    expect(issuesOfSplit({ m: 'equal', in: { seats: [] } })).toEqual([
      { path: 'in.seats', code: 'empty' },
    ]);
    expect(issuesOfSplit({ m: 'adjust', in: { seats: [], adj: {} } })).toEqual([
      { path: 'in.seats', code: 'empty' },
    ]);
  });

  it('needs at least one seat in the maps, and percentages within 0 to 10,000 basis points, and at most a million shares each', () => {
    expect(issuesOfSplit({ m: 'shares', in: {} })).toEqual([{ path: 'in', code: 'empty' }]);
    expect(issuesOfSplit({ m: 'percent', in: { [S1]: 10_001 } })).toEqual([
      { path: `in.${S1}`, code: 'amount' },
    ]);
    expect(issuesOfSplit({ m: 'shares', in: { [S1]: 1_000_000_000 } })).toEqual([]);
    expect(issuesOfSplit({ m: 'shares', in: { [S1]: 1_000_000_001 } })).toEqual([
      { path: `in.${S1}`, code: 'amount' },
    ]);
    expect(issuesOfSplit({ m: 'items', in: {} })).toEqual([{ path: 'in', code: 'type' }]);
  });
});

describe('the tombstone (spec 7.6)', () => {
  it('is {del: 1} and nothing else', () => {
    expect(parseWith(TombstoneSchema, { del: 1 })).toEqual({ ok: true, value: { del: 1 } });
    expect(parseWith(TombstoneSchema, { del: 0 })).toEqual({
      ok: false,
      issues: [{ path: 'del', code: 'flag' }],
    });
    expect(parseWith(TombstoneSchema, { del: 1, d: 'x' })).toEqual({
      ok: false,
      issues: [{ path: '', code: 'unknown_key' }],
    });
  });
});
