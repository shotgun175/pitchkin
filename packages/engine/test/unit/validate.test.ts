import { describe, expect, it, vi } from 'vitest';
import { MAX_ITEM_LINES, type ExpenseState } from '../../src/schemas/expense';
import { MAX_ISSUES } from '../../src/schemas/issues';
import type { OpKind, OpRecord } from '../../src/schemas/op';
import {
  MAX_STATE_BYTES,
  parseOpRecord,
  SUPPORTED_KINDS,
  validateOpState,
  type OpStateInput,
} from '../../src/schemas/validate';
import { MAX_GROUP_SEATS, utf8Length } from '../../src/text/normalize';

const [S1, S2, S3] = ['s000000001', 's000000002', 's000000003'] as const;
const GROUP_ID = '0199f2a0-0000-7000-8000-0000000000aa';
const E1 = '0199f2a0-0000-7000-8000-000000000001';

const GROUP = { name: 'Maple Street flat', t: 'home', cur: 'USD', simp: 1 };
const BILL: ExpenseState = {
  d: 'Groceries',
  date: '2026-10-15',
  cat: 'food.groceries',
  cur: 'USD',
  exp: 2,
  tot: 1000,
  ref: 0,
  pay: [{ s: S1, a: 1000 }],
  split: { m: 'equal', in: { seats: [S1, S2, S3] } },
  owed: { [S1]: 333, [S2]: 334, [S3]: 333 },
  eng: 1,
};

/** An op of one kind on one entity. */
const op = (
  kind: OpKind,
  entityKind: OpRecord['entity_kind'],
  entityId: string,
  state: Record<string, unknown>,
): OpStateInput => ({
  kind,
  entity_kind: entityKind,
  entity_id: entityId,
  state,
});

describe('validateOpState (spec 7.11)', () => {
  it('accepts every supported kind with a valid state and answers the state to store', () => {
    const valid: OpStateInput[] = [
      op('group.create', 'group', GROUP_ID, GROUP),
      op('group.delete', 'group', GROUP_ID, { ...GROUP, del: 1, why: 'dormant' }),
      op('group.restore', 'group', GROUP_ID, GROUP),
      op('seat.add', 'seat', S1, { name: 'Ana', st: 'active' }),
      op('seat.merge', 'seat', S2, { name: 'Ana', st: 'merged', into: S1 }),
      op('expense.put', 'expense', E1, BILL),
      op('expense.delete', 'expense', E1, { del: 1 }),
      op('comment.add', 'comment', E1, { on: E1, text: 'Got the milk' }),
      op('undo', 'expense', E1, { del: 1 }),
      op('undo', 'group', GROUP_ID, { ...GROUP, del: 1 }),
      op('version.restore', 'expense', E1, BILL),
      op('redact', 'event', GROUP_ID, {
        e: S1,
        ek: 'seat',
        seqs: [2],
        set: { name: 'Former member' },
      }),
      op('file.purge', 'event', GROUP_ID, { id: E1 }),
    ];
    for (const input of valid)
      expect(validateOpState(input), input.kind).toEqual({ ok: true, value: input.state });
  });

  it('normalizes typed text in the state it answers', () => {
    expect(
      validateOpState(op('seat.add', 'seat', S1, { name: '  Ana   Lopez ', st: 'active' })),
    ).toEqual({
      ok: true,
      value: { name: 'Ana Lopez', st: 'active' },
    });
  });

  it('answers kind_not_supported for kinds later pieces and plans bring', () => {
    const later: OpKind[] = [
      'payment.put',
      'payment.delete',
      'items.claim',
      'recurrence.put',
      'bundle.start',
    ];
    for (const kind of later) {
      expect(validateOpState(op(kind, 'payment', E1, {})), kind).toEqual({
        ok: false,
        issues: [{ path: 'kind', code: 'kind_not_supported' }],
      });
    }
    expect(SUPPORTED_KINDS.size).toBe(23);
  });

  it('refuses a kind on the wrong entity kind, and an undo of a kind it cannot restore yet', () => {
    const wrong = { ok: false, issues: [{ path: 'entity_kind', code: 'entity_kind' }] };
    expect(validateOpState(op('expense.put', 'seat', S1, BILL))).toEqual(wrong);
    expect(validateOpState(op('undo', 'payment', E1, { del: 1 }))).toEqual(wrong);
    expect(validateOpState(op('version.restore', 'event', GROUP_ID, {}))).toEqual(wrong);
  });

  it('allows the tombstone only for deletes and for an undo of a bill or comment create', () => {
    const invalid = { ok: false, issues: [{ path: 'state', code: 'invalid' }] };
    expect(validateOpState(op('expense.put', 'expense', E1, { del: 1 }))).toEqual(invalid);
    expect(validateOpState(op('undo', 'seat', S1, { del: 1 }))).toEqual(invalid);
    expect(validateOpState(op('undo', 'comment', E1, { del: 1 }))).toEqual({
      ok: true,
      value: { del: 1 },
    });
    expect(validateOpState(op('expense.delete', 'expense', E1, BILL))).toEqual({
      ok: false,
      issues: [
        { path: 'del', code: 'missing' },
        { path: '', code: 'unknown_key' },
      ],
    });
  });

  it('lets only group.delete, among the group kinds, write del, and only an undo puts it back', () => {
    const del = { ok: false, issues: [{ path: 'del', code: 'invalid' }] };
    expect(validateOpState(op('group.delete', 'group', GROUP_ID, GROUP))).toEqual(del);
    expect(validateOpState(op('group.set', 'group', GROUP_ID, { ...GROUP, del: 1 }))).toEqual(del);
    expect(validateOpState(op('version.restore', 'group', GROUP_ID, GROUP)).ok).toBe(true);
    expect(validateOpState(op('version.restore', 'group', GROUP_ID, { ...GROUP, del: 1 }))).toEqual(
      del,
    );
    expect(validateOpState(op('undo', 'group', GROUP_ID, { ...GROUP, del: 1 })).ok).toBe(true);
  });

  it('answers an issue, never a throw, for an entity id of the wrong shape', () => {
    const id = { ok: false, issues: [{ path: 'entity_id', code: 'id' }] };
    expect(validateOpState(op('expense.put', 'expense', S1, BILL))).toEqual(id);
    expect(validateOpState(op('expense.put', 'expense', E1.toUpperCase(), BILL))).toEqual(id);
    expect(validateOpState(op('undo', 'expense', '', BILL))).toEqual(id);
    expect(validateOpState(op('group.set', 'group', S1, GROUP))).toEqual(id);
    expect(
      validateOpState(
        op('redact', 'event', 'the group', { e: S1, ek: 'seat', seqs: [2], unset: ['acct'] }),
      ),
    ).toEqual(id);
    expect(validateOpState(op('seat.add', 'seat', E1, { name: 'Ana', st: 'active' }))).toEqual({
      ok: false,
      issues: [{ path: 'entity_id', code: 'seat_id' }],
    });
  });

  it('answers an issue, never a throw, for an entity id that is not text', () => {
    const answer = (kind: OpKind, entityKind: OpRecord['entity_kind'], id: unknown): unknown =>
      validateOpState(op(kind, entityKind, id as string, BILL));
    for (const id of [[E1], null, undefined, 7, { toString: 1 }]) {
      expect(answer('expense.put', 'expense', id)).toEqual({
        ok: false,
        issues: [{ path: 'entity_id', code: 'id' }],
      });
    }
    for (const id of [1_000_000_000, [S1]]) {
      expect(answer('seat.add', 'seat', id)).toEqual({
        ok: false,
        issues: [{ path: 'entity_id', code: 'seat_id' }],
      });
    }
  });

  it('refuses a seat merged into itself, whatever the op', () => {
    const state = { name: 'Ana', st: 'merged', into: S2 };
    const kinds: OpKind[] = [
      'seat.add',
      'seat.set',
      'seat.claim',
      'seat.unclaim',
      'seat.remove',
      'seat.merge',
      'seat.forget',
      'undo',
      'version.restore',
    ];
    for (const kind of kinds) {
      expect(validateOpState(op(kind, 'seat', S2, state)), kind).toEqual({
        ok: false,
        issues: [{ path: 'into', code: 'same_seat' }],
      });
    }
    expect(validateOpState(op('seat.set', 'seat', S1, state)).ok).toBe(true);
  });

  it('holds a seat op to what its kind does (spec 7.5)', () => {
    const A1 = '0199f2a0-0000-7000-8000-0000000000a1';
    const bad = (path: string, code = 'invalid'): unknown => ({
      ok: false,
      issues: [{ path, code }],
    });
    const seat = (kind: OpKind, state: Record<string, unknown>): unknown =>
      validateOpState(op(kind, 'seat', S2, state));
    expect(seat('seat.add', { name: 'Ana', st: 'merged', into: S1 })).toEqual(bad('st'));
    expect(seat('seat.add', { name: 'Ana', st: 'removed' })).toEqual(bad('st'));
    expect(seat('seat.add', { name: 'Ana', st: 'active', acct: A1 })).toEqual(bad('acct'));
    expect(seat('seat.add', { name: 'Ana', hh: 'The Lopez family', st: 'active' })).toMatchObject({
      ok: true,
    });
    expect(seat('seat.claim', { name: 'Ana', st: 'active' })).toEqual(bad('acct'));
    expect(seat('seat.claim', { name: 'Ana', st: 'removed', acct: A1 })).toEqual(bad('st'));
    expect(seat('seat.claim', { name: 'Ana', st: 'active', acct: A1 })).toMatchObject({ ok: true });
    expect(seat('seat.unclaim', { name: 'Ana', st: 'active', acct: A1 })).toEqual(bad('acct'));
    expect(seat('seat.unclaim', { name: 'Ana', st: 'removed' })).toMatchObject({ ok: true });
    expect(seat('seat.remove', { name: 'Ana', st: 'active' })).toEqual(bad('st'));
    expect(seat('seat.remove', { name: 'Ana', st: 'removed' })).toMatchObject({ ok: true });
    expect(seat('seat.merge', { name: 'Ana', st: 'active' })).toEqual(bad('st'));
    expect(seat('seat.merge', { name: 'Ana', st: 'merged', into: S2 })).toEqual(
      bad('into', 'same_seat'),
    );
    expect(seat('seat.merge', { name: 'Ana', st: 'merged', into: S1 })).toMatchObject({ ok: true });
    expect(
      seat('seat.forget', { name: 'Former member', hh: 'The Lopez family', st: 'active' }),
    ).toEqual(bad('hh'));
    expect(seat('seat.forget', { name: 'Former member', st: 'active' })).toMatchObject({
      ok: true,
    });
    expect(seat('seat.set', { name: 'Ana', st: 'removed', acct: A1 })).toMatchObject({ ok: true });
    expect(seat('undo', { name: 'Ana', st: 'merged', into: S1 })).toMatchObject({ ok: true });
  });

  it('refuses a seat map with a key the schema library would skip, so nothing unchecked is stored', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const owed = JSON.parse(
        JSON.stringify(BILL).replace('"owed":{', `"owed":{"${key}":999999,`),
      ) as Record<string, unknown>;
      expect(validateOpState(op('expense.put', 'expense', E1, owed)), key).toEqual({
        ok: false,
        issues: [{ path: 'owed', code: 'seat_id' }],
      });
      const shares = JSON.parse(
        JSON.stringify({
          ...BILL,
          split: { m: 'shares', in: { [S1]: 1000, [S2]: 1000, [S3]: 1000 } },
        }).replace('"in":{', `"in":{"${key}":"Sam owes 40",`),
      ) as Record<string, unknown>;
      expect(validateOpState(op('expense.put', 'expense', E1, shares)), key).toEqual({
        ok: false,
        issues: [{ path: 'split.in', code: 'seat_id' }],
      });
      const group = JSON.parse(
        `{"name":"Maple Street flat","t":"home","cur":"USD","simp":1,"defSplit":{"m":"equal","w":{"${S1}":1,"${key}":1}}}`,
      ) as Record<string, unknown>;
      expect(validateOpState(op('group.set', 'group', GROUP_ID, group)), key).toEqual({
        ok: false,
        issues: [{ path: 'defSplit.w', code: 'seat_id' }],
      });
    }
  });

  it('holds every map and list of seats to the seats a group may have', () => {
    const seats = (n: number): string[] =>
      Array.from({ length: n }, (_, index) => `s${String(index).padStart(9, '0')}`);
    const mapOf = (n: number, value: number): Record<string, number> =>
      Object.fromEntries(seats(n).map((seat) => [seat, value]));
    const expense = (change: Record<string, unknown>): OpStateInput =>
      op('expense.put', 'expense', E1, { ...BILL, ...change });
    const line = {
      id: 'n000000001',
      name: 'Milk',
      a: 1000,
      qty: 1000,
      kind: 'item',
      alloc: 'claims',
      taxable: 0,
    };
    const fx = { cur0: 'EUR', tot0: 900, rate: '1.1', day: '2026-10-15' };
    const cases: [string, (n: number) => OpStateInput][] = [
      ['pay', (n) => expense({ pay: seats(n).map((s) => ({ s, a: 1 })) })],
      ['split.in.seats', (n) => expense({ split: { m: 'equal', in: { seats: seats(n) } } })],
      [
        'split.in.seats',
        (n) => expense({ split: { m: 'adjust', in: { seats: seats(n), adj: {} } } }),
      ],
      [
        'split.in.adj',
        (n) => expense({ split: { m: 'adjust', in: { seats: [S1], adj: mapOf(n, 1) } } }),
      ],
      ...['exact', 'percent', 'shares', 'net'].map((m): [string, (n: number) => OpStateInput] => [
        'split.in',
        (n) => expense({ split: { m, in: mapOf(n, 1) } }),
      ]),
      ['owed', (n) => expense({ owed: mapOf(n, 5) })],
      [
        'items.lines.0.claims',
        (n) =>
          expense({
            split: { m: 'items', in: null },
            items: { lines: [{ ...line, claims: mapOf(n, 1) }], claimOpen: 0 },
          }),
      ],
      [
        'fx.split0.in.seats',
        (n) => expense({ fx: { ...fx, split0: { m: 'equal', in: { seats: seats(n) } } } }),
      ],
      [
        'fx.items0.0.claims',
        (n) =>
          expense({
            fx: { ...fx, split0: BILL.split, items0: [{ ...line, claims: mapOf(n, 1) }] },
          }),
      ],
      [
        'defSplit.w',
        (n) =>
          op('group.set', 'group', GROUP_ID, {
            ...GROUP,
            defSplit: { m: 'shares', w: mapOf(n, 1) },
          }),
      ],
    ];
    const refused = (input: OpStateInput): string[] => {
      const result = validateOpState(input);
      return result.ok ? [] : result.issues.map((issue) => `${issue.path} ${issue.code}`);
    };
    for (const [path, make] of cases) {
      const tooLong = `${path} too_long`;
      expect(refused(make(MAX_GROUP_SEATS)), path).not.toContain(tooLong);
      expect(refused(make(MAX_GROUP_SEATS + 1)), path).toEqual([tooLong]);
    }
  });

  it('takes at most 10 files on a bill, and reads none of a longer list', () => {
    const bill = (files: unknown[]): unknown =>
      validateOpState(op('expense.put', 'expense', E1, { ...BILL, files }));
    const ids = Array.from(
      { length: 11 },
      (_, n) => `0199f2a0-0000-7000-8000-${String(n).padStart(12, '0')}`,
    );
    const tooLong = { ok: false, issues: [{ path: 'files', code: 'too_long' }] };
    expect(bill(ids.slice(0, 10))).toMatchObject({ ok: true });
    expect(bill(ids)).toEqual(tooLong);
    expect(bill(Array.from({ length: 11 }, () => 7))).toEqual(tooLong);
  });

  it('answers a few issues for a map or list of any size', () => {
    const bad = Object.fromEntries(Array.from({ length: 5000 }, (_, n) => [`x${n}`, 'x']));
    expect(validateOpState(op('expense.put', 'expense', E1, { ...BILL, owed: bad }))).toEqual({
      ok: false,
      issues: [{ path: 'owed', code: 'too_long' }],
    });
    const lines = Array.from({ length: MAX_ITEM_LINES }, () => 'x');
    const itemized = { ...BILL, split: { m: 'items', in: null }, items: { lines, claimOpen: 0 } };
    const result = validateOpState(op('expense.put', 'expense', E1, itemized));
    expect(result.ok ? 0 : result.issues.length).toBe(MAX_ISSUES);
  });

  it('never searches the issues it has found so far, which would take quadratic time', () => {
    const lines = Array.from({ length: MAX_ITEM_LINES }, () => 'x');
    const itemized = { ...BILL, split: { m: 'items', in: null }, items: { lines, claimOpen: 0 } };
    const includes = vi.spyOn(Array.prototype, 'includes');
    try {
      validateOpState(op('expense.put', 'expense', E1, itemized));
      const longest = includes.mock.contexts.map((list) => (list as unknown[]).length);
      expect(Math.max(0, ...longest)).toBeLessThan(100);
    } finally {
      includes.mockRestore();
    }
  });

  it('takes the largest honest bill, and no state of more than 65,536 bytes', () => {
    const seat = (n: number): string => `s${String(n).padStart(9, '0')}`;
    const each = (n: number, from: number, value: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [seat(from + i), value]));
    const itemized = (people: number, notes: string): Record<string, unknown> => ({
      ...BILL,
      notes,
      split: { m: 'items', in: null },
      owed: each(MAX_GROUP_SEATS, 0, 61_728),
      items: {
        claimOpen: 0,
        lines: Array.from({ length: MAX_ITEM_LINES }, (_, i) => ({
          id: seat(i),
          name: 'Twenty letters here.',
          a: 123_456,
          qty: 1_000,
          kind: 'item',
          alloc: 'claims',
          taxable: 1,
          claims: each(people, i % 50, 1_000),
          scanRef: 12,
        })),
      },
    });
    const issuesFor = (state: Record<string, unknown>): unknown => {
      const result = validateOpState(op('expense.put', 'expense', E1, state));
      return result.ok ? [] : result.issues;
    };
    const size = (state: object): number => utf8Length(JSON.stringify(state));
    // 200 people, 200 lines with 4 people each, and as many bytes of notes as there may be. The money
    // recheck does not know itemized bills yet, and gets to say so.
    const honest = itemized(4, '\u{4E2D}'.repeat(2_000));
    expect(size(honest)).toBeGreaterThan(49_152);
    expect(issuesFor(honest)).toEqual([{ path: 'split.m', code: 'method_not_supported' }]);

    const left = MAX_STATE_BYTES - size(itemized(8, ''));
    const most = itemized(8, '\u{1F600}'.repeat(Math.floor(left / 4)) + 'x'.repeat(left % 4));
    expect([MAX_STATE_BYTES, size(most)]).toEqual([65_536, 65_536]);
    expect(issuesFor(most)).toEqual([{ path: 'split.m', code: 'method_not_supported' }]);
    const tooLarge = [{ path: '', code: 'too_large' }];
    expect(issuesFor({ ...most, d: `${BILL.d}x` })).toEqual(tooLarge);
    // Bytes count, not letters: one letter of two bytes in place of one of one.
    expect(issuesFor({ ...most, d: '\u{DF}roceries' })).toEqual(tooLarge);
    // The text that is stored counts, not the one that was typed.
    expect(issuesFor({ ...most, d: `  ${BILL.d}\n` })).toEqual(issuesFor(most));
  });

  it('runs the money recheck on every expense state', () => {
    expect(
      validateOpState(
        op('expense.put', 'expense', E1, { ...BILL, owed: { [S1]: 334, [S2]: 333, [S3]: 333 } }),
      ),
    ).toEqual({
      ok: false,
      issues: [{ path: `owed.${S1}`, code: 'owed_mismatch' }],
    });
    expect(validateOpState(op('expense.put', 'expense', E1, { ...BILL, tot: 0 }))).toEqual({
      ok: false,
      issues: [{ path: 'tot', code: 'total' }],
    });
  });
});

describe('parseOpRecord (spec 7.3)', () => {
  it('checks the envelope and leaves the state to validateOpState', () => {
    const row = {
      group_id: GROUP_ID,
      seq: 1,
      op_id: '0199f2a0-0000-7000-9000-000000000001',
      bundle_id: null,
      kind: 'group.create',
      entity_kind: 'group',
      entity_id: GROUP_ID,
      rev: 1,
      prev_seq: null,
      undoes_seq: null,
      actor_seat_id: null,
      actor_kind: 'system',
      device_id: null,
      state: { anything: true },
      patch: null,
      delta: null,
      client_at: null,
      created_at: 1_792_022_400_000,
      schema_v: 1,
      redacted_at: null,
    };
    expect(parseOpRecord(row)).toEqual({ ok: true, value: row });
    expect(parseOpRecord({ ...row, seq: -1 })).toEqual({
      ok: false,
      issues: [{ path: 'seq', code: 'amount' }],
    });
  });
});
