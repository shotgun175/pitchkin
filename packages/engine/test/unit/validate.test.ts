import { describe, expect, it } from 'vitest';
import type { ExpenseState } from '../../src/schemas/expense';
import type { OpKind, OpRecord } from '../../src/schemas/op';
import {
  parseOpRecord,
  SUPPORTED_KINDS,
  validateOpState,
  type OpStateInput,
} from '../../src/schemas/validate';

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
      'device.join',
      'link.reset',
    ];
    for (const kind of later) {
      expect(validateOpState(op(kind, 'payment', E1, {})), kind).toEqual({
        ok: false,
        issues: [{ path: 'kind', code: 'kind_not_supported' }],
      });
    }
    expect(SUPPORTED_KINDS.size).toBe(19);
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

  it('lets only group.delete, among the group kinds, write del, and an undo or restore either way', () => {
    const del = { ok: false, issues: [{ path: 'del', code: 'invalid' }] };
    expect(validateOpState(op('group.delete', 'group', GROUP_ID, GROUP))).toEqual(del);
    expect(validateOpState(op('group.set', 'group', GROUP_ID, { ...GROUP, del: 1 }))).toEqual(del);
    expect(validateOpState(op('version.restore', 'group', GROUP_ID, GROUP)).ok).toBe(true);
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
