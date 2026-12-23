import { describe, expect, it } from 'vitest';
import { PHONE_KINDS, SyncRequestSchema, type SyncRequest } from '../../src/api/sync';
import { parseWith } from '../../src/schemas/issues';

const G = '0199f2a0-0000-7000-8000-0000000000aa';
const [S1, S2] = ['s000000001', 's000000002'] as const;
const SECRET = 'abcdefghijklmnopqrstuv';
const OTHER_SECRET = 'ABCDEFGHIJKLMNOPQRSTU_';

/** The nth canonical UUID of these tests. */
const uuid = (n: number): string => `0199f2a0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

/** The envelope of the nth op. */
const head = (n: number): { id: string; g: string; at: number } => ({
  id: uuid(0x1000 + n),
  g: G,
  at: 1_792_022_400_000 + n,
});

/** One op of every kind a phone may send, each on its own entity, so spread over several groups. */
const EVERY_KIND = [
  {
    ...head(1),
    g: uuid(0xa1),
    k: 'group.create',
    s: { name: 'Lakeside cabin' },
    create: { kind: 'group', seat: { id: S1, name: 'Ana' }, link: SECRET },
  },
  { ...head(2), g: uuid(0xa2), ep: 1, k: 'group.set', b: 3, p: { name: 'Lake', av: null } },
  { ...head(3), g: uuid(0xa3), ep: 1, k: 'group.delete', b: 3 },
  { ...head(4), g: uuid(0xa4), ep: 1, k: 'group.restore', b: 4 },
  { ...head(5), k: 'seat.add', e: S1, s: { name: 'Bo', st: 'active' } },
  { ...head(6), ep: 2, k: 'seat.set', e: S2, b: 1, p: { hh: 'Home' } },
  { ...head(7), k: 'expense.put', e: uuid(7), b: 0, s: { d: 'Dinner' } },
  { ...head(8), ep: 1, k: 'expense.delete', e: uuid(8), b: 2 },
  { ...head(9), k: 'comment.add', e: uuid(9), s: { on: uuid(7), text: 'Thanks' } },
  { ...head(10), ep: 1, k: 'comment.delete', e: uuid(10), b: 1 },
  { ...head(11), ep: 1, k: 'undo', ek: 'expense', e: uuid(11), b: 2, u: 9 },
  { ...head(12), ep: 1, k: 'version.restore', ek: 'seat', e: 's000000003', b: 2, u: 5 },
  { ...head(13), g: uuid(0xa5), k: 'link.set', link: { from: SECRET, to: null } },
  { ...head(14), g: uuid(0xa6), k: 'link.reset', link: { from: SECRET, to: OTHER_SECRET } },
];

/** An op of a kind that this Worker does not take from a phone, as a later phone might send it. */
const later = { ...head(20), k: 'payment.put', e: uuid(20), ep: 'x', b: 0, s: { a: 1 }, extra: 1 };

const REQUEST = {
  tag: 'Zk3_aB-9xQ2mN7pL',
  cursors: { [G]: 41, [uuid(1)]: 0 },
  account_seq: 3,
  account_rev: 0,
  client_version: '0.1.12',
  ops: EVERY_KIND as unknown[],
  diag: { csp: 2, dirs: { 'script-src': 1, 'style-src-attr': 1 } } as unknown,
};

/** The issues a request gets, or [] when it passes. */
function issuesOf(change: Record<string, unknown>): unknown {
  const result = parseWith(SyncRequestSchema, { ...REQUEST, ...change });
  return result.ok ? [] : result.issues;
}

/** The parsed request, which must pass. */
function parsed(change: Record<string, unknown>): SyncRequest {
  const result = parseWith(SyncRequestSchema, { ...REQUEST, ...change });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

/** n creates of bills, each its own. */
const creates = (n: number): unknown[] =>
  Array.from({ length: n }, (_, i) => ({ ...head(i), k: 'expense.put', e: uuid(i), b: 0, s: {} }));

describe('SyncRequestSchema', () => {
  it('takes a full request with one op of every kind a phone may send, unchanged', () => {
    expect(EVERY_KIND.map((op) => op.k).sort()).toEqual([...PHONE_KINDS].sort());
    expect(parsed({})).toEqual(REQUEST);
    const first = {
      tag: null,
      cursors: {},
      account_seq: null,
      account_rev: null,
      ops: [],
      diag: null,
    };
    expect(parsed(first)).toEqual({ ...REQUEST, ...first });
  });

  it('normalizes the typed name of a new group, and leaves a state for its own check', () => {
    const op = EVERY_KIND[0] as { create: { seat: object } };
    const seat = { id: S1, name: '  Ana   Lopez ' };
    const [create] = parsed({
      ops: [{ ...op, s: { d: ' x  y ' }, create: { ...op.create, seat } }],
    }).ops;
    expect(create).toMatchObject({ s: { d: ' x  y ' }, create: { seat: { name: 'Ana Lopez' } } });
  });

  it('takes an edit without an epoch, which only that op pays for, and no epoch that is not one', () => {
    const { ep, ...edit } = EVERY_KIND[7] as { ep: number };
    expect(ep).toBe(1);
    expect(parsed({ ops: [edit] }).ops).toEqual([edit]);
    expect(issuesOf({ ops: [{ ...edit, ep: 0 }] })).toEqual([{ path: 'ops.0.ep', code: 'amount' }]);
    expect(issuesOf({ ops: [{ ...edit, ep: '1' }] })).toEqual([{ path: 'ops.0.ep', code: 'type' }]);
  });

  it('takes 50 ops and refuses 51', () => {
    expect(issuesOf({ ops: creates(50) })).toEqual([]);
    expect(issuesOf({ ops: creates(51) })).toEqual([{ path: 'ops', code: 'too_long' }]);
  });

  it.each(['payment.put', 'seat.claim', 'unsupported', 'constructor', 'k', 'k'.repeat(40)])(
    'takes an op of the kind %s for its own answer, and keeps nothing of it but its envelope',
    (k) => {
      const [bill] = creates(1);
      expect(parsed({ ops: [{ ...later, k }, bill] }).ops).toEqual([
        { ...head(20), k: 'unsupported' },
        bill,
      ]);
    },
  );

  it('leaves an op of an unknown kind out of the rule of one op for each entity', () => {
    const [bill] = creates(1) as { e: string }[];
    const same = { ...later, e: bill?.e };
    const set = { ...EVERY_KIND[1], g: G };
    expect(issuesOf({ ops: [same, bill, { ...later, id: uuid(21) }, set] })).toEqual([]);
  });

  it('refuses a second op on one entity, a group and its link being one', () => {
    const [bill, other] = creates(2) as { e: string }[];
    const again = { ...EVERY_KIND[7], e: bill?.e };
    expect(issuesOf({ ops: [bill, other, again] })).toEqual([{ path: 'ops.2', code: 'invalid' }]);
    const set = { ...EVERY_KIND[1], g: G };
    const link = { ...EVERY_KIND[12], g: G };
    const undo = { ...EVERY_KIND[10], ek: 'group', e: G };
    expect(issuesOf({ ops: [set, link] })).toEqual([{ path: 'ops.1', code: 'invalid' }]);
    expect(issuesOf({ ops: [undo, link] })).toEqual([{ path: 'ops.1', code: 'invalid' }]);
    // The same name id in two groups is two names.
    const seat = EVERY_KIND[4];
    expect(issuesOf({ ops: [seat, { ...seat, g: uuid(0xb1) }] })).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string, string]>([
    ['an unknown key', { extra: 1 }, '', 'unknown_key'],
    ['an unknown key in an op', { ops: [{ ...EVERY_KIND[2], acct: 1 }] }, 'ops.0', 'unknown_key'],
    ['an op without a kind', { ops: [{ ...head(1), e: S1 }] }, 'ops.0.k', 'kind'],
    ['a kind that is no text', { ops: [{ ...head(1), k: 7 }] }, 'ops.0.k', 'kind'],
    ['an empty kind', { ops: [{ ...head(1), k: '' }] }, 'ops.0.k', 'kind'],
    ['a kind of 41 characters', { ops: [{ ...head(1), k: 'k'.repeat(41) }] }, 'ops.0.k', 'kind'],
    ['an op of a later kind with a bad id', { ops: [{ ...later, id: 'x' }] }, 'ops.0.id', 'id'],
    ['an op of a later kind with a bad group', { ops: [{ ...later, g: 1 }] }, 'ops.0.g', 'type'],
    [
      'an op of a later kind made at no time',
      { ops: [{ ...later, at: -1 }] },
      'ops.0.at',
      'amount',
    ],
    ['a missing field', { cursors: undefined }, 'cursors', 'type'],
    ['a negative cursor', { cursors: { [G]: -1 } }, 'cursors', 'amount'],
    ['a cursor that is no number', { cursors: { [G]: '4' } }, 'cursors', 'amount'],
    ['a cursor of no group', { cursors: { constructor: 1 } }, 'cursors', 'id'],
    ['cursors in a list', { cursors: [] }, 'cursors', 'type'],
    ['a tag of 15 characters', { tag: 'Zk3_aB-9xQ2mN7p' }, 'tag', 'invalid'],
    ['a version that is none', { client_version: 'latest' }, 'client_version', 'invalid'],
    [
      'a secret of 21 characters',
      { ops: [{ ...EVERY_KIND[13], link: { from: null, to: SECRET.slice(1) } }] },
      'ops.0.link.to',
      'invalid',
    ],
    [
      'a reset to no link',
      { ops: [{ ...EVERY_KIND[13], link: { from: SECRET, to: null } }] },
      'ops.0.link.to',
      'invalid',
    ],
    [
      'an undo whose entity does not fit its kind',
      { ops: [{ ...EVERY_KIND[10], ek: 'seat' }] },
      'ops.0.e',
      'id',
    ],
    ['too many violations', { diag: { csp: 1_001, dirs: {} } }, 'diag.csp', 'amount'],
    [
      'too many violations of one directive',
      { diag: { csp: 1, dirs: { 'img-src': 1_001 } } },
      'diag.dirs',
      'amount',
    ],
  ])('refuses %s with one issue', (_name, change, path, code) => {
    expect(issuesOf(change)).toEqual([{ path, code }]);
  });

  it('takes 500 cursors and refuses 501', () => {
    const of = (n: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [uuid(i), i]));
    expect(issuesOf({ cursors: of(500) })).toEqual([]);
    expect(issuesOf({ cursors: of(501) })).toEqual([{ path: 'cursors', code: 'too_long' }]);
  });

  it('counts the directives a browser reports for scripts and styles', () => {
    const dirs = { 'script-src-elem': 1, 'script-src-attr': 2, 'style-src-elem': 3 };
    expect(parsed({ diag: { csp: 6, dirs } }).diag).toEqual({ csp: 6, dirs });
  });

  it('drops a directive it does not know, whatever its value', () => {
    const dirs = JSON.parse('{"img-src": 3, "future-src": "x", "__proto__": 9}') as unknown;
    expect(parsed({ diag: { csp: 1_000, dirs } }).diag).toEqual({
      csp: 1_000,
      dirs: { 'img-src': 3 },
    });
  });

  it('never puts a value that was sent into an issue', () => {
    const sentinel = 'SENTINEL-0199f2a0';
    const changes: Record<string, unknown>[] = [
      ...Object.keys(REQUEST).map((key) => ({ [key]: sentinel })),
      { [sentinel]: 1 },
      { cursors: { [sentinel]: 1 } },
      { cursors: { [G]: sentinel } },
      { diag: { csp: sentinel, dirs: sentinel } },
      { diag: { csp: 1, dirs: { 'img-src': sentinel } } },
      ...EVERY_KIND.flatMap((op) =>
        Object.keys(op).map((key) => ({ ops: [{ ...op, [key]: sentinel }] })),
      ),
      ...EVERY_KIND.map((op) => ({ ops: [{ ...op, [sentinel]: 1 }] })),
      { ops: [{ ...EVERY_KIND[12], link: { from: sentinel, to: sentinel } }] },
      {
        ops: [
          {
            ...EVERY_KIND[0],
            create: { kind: sentinel, seat: { id: sentinel, name: sentinel.repeat(90) }, link: 1 },
          },
        ],
      },
    ];
    let refused = 0;
    for (const change of changes) {
      const text = JSON.stringify(issuesOf(change));
      expect(text).not.toContain(sentinel);
      expect(text).not.toContain(G);
      if (text !== '[]') refused += 1;
    }
    // A state is only checked op by op, so a sentinel in one of the four passes here; one in place of
    // a kind is a kind this Worker does not take, which that op alone is refused for.
    expect(refused).toBe(changes.length - 4 - EVERY_KIND.length);
  });
});
