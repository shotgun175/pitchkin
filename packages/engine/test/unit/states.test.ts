import type * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { parseWith } from '../../src/schemas/issues';
import {
  CommentStateSchema,
  FilePurgeStateSchema,
  GroupStateSchema,
  PaymentStateSchema,
  RedactStateSchema,
  SeatStateSchema,
} from '../../src/schemas/states';

const [S1, S2] = ['s000000001', 's000000002'] as const;
const E1 = '0199f2a0-0000-7000-8000-000000000001';
const A1 = '0199f2a0-0000-7000-8000-0000000000a1';

const PAYMENT = {
  from: S1,
  to: S2,
  a: 2500,
  cur: 'USD',
  exp: 2,
  date: '2026-10-15',
  meth: 'cash',
  auto: 0,
  eng: 1,
};
const GROUP = { name: 'Lakeside cabin weekend', t: 'trip', cur: 'USD', simp: 0 };
const SEAT = { name: 'Ana', st: 'active' };
const COMMENT = { on: E1, text: 'I paid the deposit.' };
const REDACT = { e: S1, ek: 'seat', seqs: [3, 7], set: { name: 'Former member' } };

/** The issues a schema answers for an input, or [] when it passes. */
const issuesOf = (schema: v.GenericSchema, input: unknown): unknown => {
  const result = parseWith(schema, input);
  return result.ok ? [] : result.issues;
};

describe('payment states (spec 7.6, 7.8)', () => {
  it('accepts a payment from one seat to another', () => {
    expect(issuesOf(PaymentStateSchema, PAYMENT)).toEqual([]);
    expect(
      issuesOf(PaymentStateSchema, { ...PAYMENT, auto: 1, bundle: E1, notes: 'Thanks' }),
    ).toEqual([]);
  });

  it('refuses a payment to the payer, a zero amount, a wrong exponent and an unknown method', () => {
    expect(issuesOf(PaymentStateSchema, { ...PAYMENT, to: S1 })).toEqual([
      { path: 'to', code: 'same_seat' },
    ]);
    expect(issuesOf(PaymentStateSchema, { ...PAYMENT, a: 0 })).toEqual([
      { path: 'a', code: 'amount' },
    ]);
    expect(issuesOf(PaymentStateSchema, { ...PAYMENT, cur: 'JPY' })).toEqual([
      { path: 'exp', code: 'exponent' },
    ]);
    expect(issuesOf(PaymentStateSchema, { ...PAYMENT, meth: 'card' })).toEqual([
      { path: 'meth', code: 'enum' },
    ]);
  });
});

describe('group states (spec 7.6; 18.5 settled here)', () => {
  it('accepts the settings and normalizes the name', () => {
    expect(parseWith(GroupStateSchema, { ...GROUP, name: '  Lakeside   cabin weekend ' })).toEqual({
      ok: true,
      value: GROUP,
    });
    const split = { m: 'percent', w: { [S1]: 6000, [S2]: 4000 } };
    expect(
      issuesOf(GroupStateSchema, { ...GROUP, t: 'couple', defSplit: split, av: E1, cov: A1 }),
    ).toEqual([]);
  });

  it('records a soft delete and the dormant sweep reason with the settings', () => {
    expect(issuesOf(GroupStateSchema, { ...GROUP, del: 1 })).toEqual([]);
    expect(issuesOf(GroupStateSchema, { ...GROUP, del: 1, why: 'dormant_nolink' })).toEqual([]);
    expect(issuesOf(GroupStateSchema, { ...GROUP, why: 'dormant' })).toEqual([
      { path: 'why', code: 'invalid' },
    ]);
    expect(issuesOf(GroupStateSchema, { ...GROUP, del: 0 })).toEqual([
      { path: 'del', code: 'flag' },
    ]);
  });

  it('refuses an unknown type, a name past 60 graphemes and a default split by exact amounts', () => {
    expect(issuesOf(GroupStateSchema, { ...GROUP, t: 'party' })).toEqual([
      { path: 't', code: 'enum' },
    ]);
    expect(issuesOf(GroupStateSchema, { ...GROUP, name: 'x'.repeat(61) })).toEqual([
      { path: 'name', code: 'too_long' },
    ]);
    expect(issuesOf(GroupStateSchema, { ...GROUP, defSplit: { m: 'exact', w: {} } })).toEqual([
      { path: 'defSplit.m', code: 'split_method' },
    ]);
  });

  it('holds a default split to its method: percent adds up to 10,000 and shares has a weight above zero', () => {
    const bad = [{ path: 'defSplit', code: 'invalid' }];
    expect(
      issuesOf(GroupStateSchema, { ...GROUP, defSplit: { m: 'percent', w: { [S1]: 1 } } }),
    ).toEqual(bad);
    expect(
      issuesOf(GroupStateSchema, {
        ...GROUP,
        defSplit: { m: 'percent', w: { [S1]: 6000, [S2]: 4001 } },
      }),
    ).toEqual(bad);
    expect(issuesOf(GroupStateSchema, { ...GROUP, defSplit: { m: 'shares', w: {} } })).toEqual(bad);
    expect(
      issuesOf(GroupStateSchema, { ...GROUP, defSplit: { m: 'shares', w: { [S1]: 0, [S2]: 0 } } }),
    ).toEqual(bad);
    expect(issuesOf(GroupStateSchema, { ...GROUP, defSplit: { m: 'equal', w: {} } })).toEqual([]);
    expect(
      issuesOf(GroupStateSchema, { ...GROUP, defSplit: { m: 'equal', w: { [S1]: 1, [S2]: 1 } } }),
    ).toEqual([]);
    expect(
      issuesOf(GroupStateSchema, {
        ...GROUP,
        defSplit: { m: 'shares', w: { [S1]: 1500, [S2]: 0 } },
      }),
    ).toEqual([]);
    const million = (more: number): unknown =>
      issuesOf(GroupStateSchema, {
        ...GROUP,
        defSplit: { m: 'shares', w: { [S1]: 1_000_000_000 + more } },
      });
    expect(million(0)).toEqual([]);
    expect(million(1)).toEqual([{ path: `defSplit.w.${S1}`, code: 'amount' }]);
  });
});

describe('seat states (spec 7.6)', () => {
  it('accepts a name, a household and a claiming account', () => {
    expect(issuesOf(SeatStateSchema, { ...SEAT, hh: 'Garcia household', acct: A1 })).toEqual([]);
  });

  it('names the kept seat exactly when the seat is merged (R6)', () => {
    expect(issuesOf(SeatStateSchema, { ...SEAT, st: 'merged', into: S2 })).toEqual([]);
    expect(issuesOf(SeatStateSchema, { ...SEAT, st: 'merged' })).toEqual([
      { path: 'into', code: 'invalid' },
    ]);
    expect(issuesOf(SeatStateSchema, { ...SEAT, into: S2 })).toEqual([
      { path: 'into', code: 'invalid' },
    ]);
  });

  it('refuses a name past 40 graphemes, an empty name and an unknown status', () => {
    expect(
      issuesOf(SeatStateSchema, { ...SEAT, name: 'Maximiliana Rosalind Octavia Fairweathers' }),
    ).toEqual([{ path: 'name', code: 'too_long' }]);
    expect(issuesOf(SeatStateSchema, { ...SEAT, name: '\u{200B}' })).toEqual([
      { path: 'name', code: 'name_invalid' },
    ]);
    expect(issuesOf(SeatStateSchema, { ...SEAT, st: 'left' })).toEqual([
      { path: 'st', code: 'enum' },
    ]);
  });
});

describe('comment states (spec 7.6; 18.5 settled here)', () => {
  it('holds the expense it belongs to and multi-line text', () => {
    expect(parseWith(CommentStateSchema, { on: E1, text: 'Line one\r\nline two ' })).toEqual({
      ok: true,
      value: { on: E1, text: 'Line one\nline two' },
    });
  });

  it('refuses empty text, text past 1,000 graphemes and a malformed expense id', () => {
    expect(issuesOf(CommentStateSchema, { ...COMMENT, text: ' ' })).toEqual([
      { path: 'text', code: 'name_invalid' },
    ]);
    expect(issuesOf(CommentStateSchema, { ...COMMENT, text: 'x'.repeat(1001) })).toEqual([
      { path: 'text', code: 'too_long' },
    ]);
    expect(issuesOf(CommentStateSchema, { ...COMMENT, on: 's000000001' })).toEqual([
      { path: 'on', code: 'id' },
    ]);
  });
});

describe('redact and file.purge events (spec 7.5, 7.10)', () => {
  it('accepts a redaction that sets text or removes the account id', () => {
    expect(issuesOf(RedactStateSchema, REDACT)).toEqual([]);
    expect(
      issuesOf(RedactStateSchema, {
        e: E1,
        ek: 'expense',
        seqs: [4],
        set: { d: '(erased)', notes: '(erased)' },
      }),
    ).toEqual([]);
    expect(issuesOf(RedactStateSchema, { e: S1, ek: 'seat', seqs: [2], unset: ['acct'] })).toEqual(
      [],
    );
    expect(
      issuesOf(RedactStateSchema, {
        e: S1,
        ek: 'seat',
        seqs: [2, 5],
        set: { name: 'Former member' },
        unset: ['hh'],
      }),
    ).toEqual([]);
    expect(
      issuesOf(RedactStateSchema, { e: E1, ek: 'payment', seqs: [4], set: { notes: '(erased)' } }),
    ).toEqual([]);
    expect(
      issuesOf(RedactStateSchema, { e: E1, ek: 'comment', seqs: [4], set: { text: '(erased)' } }),
    ).toEqual([]);
  });

  it('refuses a redaction that rewrites nothing, or a field its entity kind does not have', () => {
    const none = [{ path: 'set', code: 'redaction' }];
    expect(issuesOf(RedactStateSchema, { ...REDACT, set: {} })).toEqual(none);
    expect(issuesOf(RedactStateSchema, { ...REDACT, set: { text: 'x' } })).toEqual(none);
    expect(issuesOf(RedactStateSchema, { ...REDACT, set: { name: 'x', d: 'y' } })).toEqual(none);
    expect(
      issuesOf(RedactStateSchema, { e: E1, ek: 'expense', seqs: [4], set: { name: 'x' } }),
    ).toEqual(none);
    expect(
      issuesOf(RedactStateSchema, { e: E1, ek: 'payment', seqs: [4], set: { d: 'x' } }),
    ).toEqual(none);
    expect(
      issuesOf(RedactStateSchema, { e: E1, ek: 'comment', seqs: [4], set: { notes: 'x' } }),
    ).toEqual(none);
    expect(
      issuesOf(RedactStateSchema, { e: E1, ek: 'expense', seqs: [4], unset: ['acct'] }),
    ).toEqual([{ path: 'unset', code: 'redaction' }]);
    expect(
      issuesOf(RedactStateSchema, {
        e: E1,
        ek: 'comment',
        seqs: [4],
        set: { text: 'x' },
        unset: ['hh'],
      }),
    ).toEqual([{ path: 'unset', code: 'redaction' }]);
    expect(
      issuesOf(RedactStateSchema, { e: S1, ek: 'seat', seqs: [2], unset: ['hh', 'hh'] }),
    ).toEqual([{ path: 'unset', code: 'duplicate' }]);
    expect(issuesOf(RedactStateSchema, { e: S1, ek: 'seat', seqs: [2], unset: ['name'] })).toEqual([
      { path: 'unset.0', code: 'enum' },
    ]);
  });

  it('refuses an id of the wrong kind, a redaction that changes nothing, repeated seqs and amounts', () => {
    expect(
      issuesOf(RedactStateSchema, { e: S1, ek: 'expense', seqs: [3, 7], set: { d: '(erased)' } }),
    ).toEqual([{ path: 'e', code: 'id' }]);
    expect(issuesOf(RedactStateSchema, { e: S1, ek: 'seat', seqs: [3] })).toEqual([
      { path: 'set', code: 'redaction' },
    ]);
    expect(issuesOf(RedactStateSchema, { ...REDACT, seqs: [3, 3] })).toEqual([
      { path: 'seqs', code: 'duplicate' },
    ]);
    expect(issuesOf(RedactStateSchema, { ...REDACT, set: { tot: 0 } })).toEqual([
      { path: 'set', code: 'unknown_key' },
    ]);
    expect(issuesOf(RedactStateSchema, { ...REDACT, ek: 'group' })).toEqual([
      { path: 'ek', code: 'entity_kind' },
    ]);
  });

  it('names a purged file by its id', () => {
    expect(issuesOf(FilePurgeStateSchema, { id: E1 })).toEqual([]);
    expect(issuesOf(FilePurgeStateSchema, { id: 'receipt.jpg' })).toEqual([
      { path: 'id', code: 'id' },
    ]);
  });
});

describe('every state schema keeps typed text out of its issues (spec 7.11, M16)', () => {
  const SENTINEL = 'Sentinel 7f3a, Sam owes $40';
  const MUTATIONS: readonly unknown[] = [
    SENTINEL,
    { [SENTINEL]: -1 },
    [SENTINEL],
    -1,
    null,
    { m: SENTINEL },
  ];
  const VALID: readonly [string, v.GenericSchema, Record<string, unknown>][] = [
    ['payment', PaymentStateSchema, PAYMENT],
    ['group', GroupStateSchema, { ...GROUP, defSplit: { m: 'shares', w: { [S1]: 1000 } } }],
    ['seat', SeatStateSchema, SEAT],
    ['comment', CommentStateSchema, COMMENT],
    ['redact', RedactStateSchema, REDACT],
    ['file.purge', FilePurgeStateSchema, { id: E1 }],
  ];

  it('accepts each valid state and refuses each mutation with codes alone', () => {
    for (const [name, schema, state] of VALID) {
      expect(parseWith(schema, state).ok, name).toBe(true);
      for (const field of [...Object.keys(state), SENTINEL]) {
        for (const mutation of MUTATIONS) {
          const result = parseWith(schema, { ...state, [field]: mutation });
          if (!result.ok)
            expect(JSON.stringify(result.issues), `${name}.${field}`).not.toContain('Sentinel');
        }
      }
    }
  });
});
