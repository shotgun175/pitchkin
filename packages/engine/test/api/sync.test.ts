import { describe, expect, it } from 'vitest';
import { PHONE_KINDS, SyncRequestSchema, type SyncRequest } from '../../src/api/sync';
import { parseWith, type Issue } from '../../src/schemas/issues';
import type { OpKind } from '../../src/schemas/op';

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
  account: uuid(0xc1),
  cursors: { [G]: 41, [uuid(1)]: 0 },
  account_seq: 3,
  account_rev: 0,
  client_version: '0.1.12',
  ops: EVERY_KIND as unknown[],
  diag: { csp: 2, dirs: { 'script-src': 1, 'style-src-attr': 1 }, sums: 1 } as unknown,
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

/** A good bill to stand beside another op; its entity is in no op of EVERY_KIND. */
const BILL = { ...head(30), k: 'expense.put', e: uuid(30), b: 0, s: { d: 'Lunch' } };

/** The nth op of EVERY_KIND by its kind, with some fields changed; undefined takes a field away. */
function opOf(k: string, change: Record<string, unknown> = {}): Record<string, unknown> {
  const op = EVERY_KIND.find((one) => one.k === k);
  return Object.fromEntries(
    Object.entries({ ...op, ...change }).filter(([, value]) => value !== undefined),
  );
}

/** The issues of an op that must come out as malformed, beside a bill that must come through. */
function malformed(op: Record<string, unknown>): readonly Issue[] {
  const [first, second] = parsed({ ops: [op, BILL] }).ops;
  expect(second).toEqual(BILL);
  const issues = first?.k === 'malformed' ? first.issues : [];
  const { id, g, at } = op;
  // It says the kind it was meant as, which decides who may be told about it.
  const of = PHONE_KINDS.has(op['k'] as OpKind) ? op['k'] : null;
  expect(first).toEqual({ id, g, at, k: 'malformed', of, issues });
  return issues;
}

/** A group.create with some fields of its create part changed. */
const creating = (change: object): Record<string, unknown> => {
  const seat = { id: S1, name: 'Ana' };
  return opOf('group.create', { create: { kind: 'group', seat, link: SECRET, ...change } });
};

describe('SyncRequestSchema', () => {
  it('takes a full request with one op of every kind a phone may send, unchanged', () => {
    expect(EVERY_KIND.map((op) => op.k).sort()).toEqual([...PHONE_KINDS].sort());
    expect(parsed({})).toEqual(REQUEST);
    const first = {
      tag: null,
      account: null,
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
    expect(malformed({ ...edit, ep: 0 })).toEqual([{ path: 'ep', code: 'amount' }]);
    expect(malformed({ ...edit, ep: '1' })).toEqual([{ path: 'ep', code: 'type' }]);
  });

  it('takes 50 ops and refuses 51', () => {
    expect(issuesOf({ ops: creates(50) })).toEqual([]);
    expect(issuesOf({ ops: creates(51) })).toEqual([{ path: 'ops', code: 'too_long' }]);
  });

  it.each([
    'payment.put',
    'seat.claim',
    'unsupported',
    'malformed',
    'constructor',
    '',
    'k'.repeat(900),
  ])(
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
    const undone = opOf('undo', { e: bill?.e });
    expect(issuesOf({ ops: [bill, undone] })).toEqual([{ path: 'ops.1', code: 'invalid' }]);
    const seat = EVERY_KIND[4];
    const renamed = opOf('seat.set', { e: S1 });
    expect(issuesOf({ ops: [seat, renamed] })).toEqual([{ path: 'ops.1', code: 'invalid' }]);
    // The same name id in two groups is two names.
    expect(issuesOf({ ops: [seat, { ...seat, id: uuid(0xb2), g: uuid(0xb1) }] })).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string, string]>([
    ['an unknown key', { extra: 1 }, '', 'unknown_key'],
    ['an op of a later kind with a bad id', { ops: [{ ...later, id: 'x' }] }, 'ops.0.id', 'id'],
    ['an op of a later kind with a bad group', { ops: [{ ...later, g: 1 }] }, 'ops.0.g', 'type'],
    [
      'an op of a later kind made at no time',
      { ops: [{ ...later, at: -1 }] },
      'ops.0.at',
      'amount',
    ],
    ['an op that is none', { ops: [7] }, 'ops.0', 'type'],
    ['an op in a list', { ops: [[]] }, 'ops.0', 'type'],
    ['an op without an id', { ops: [opOf('undo', { id: undefined })] }, 'ops.0.id', 'missing'],
    ['an op without a group', { ops: [opOf('undo', { g: undefined })] }, 'ops.0.g', 'missing'],
    ['an op without a time', { ops: [opOf('undo', { at: undefined })] }, 'ops.0.at', 'missing'],
    ['an op with a bad id', { ops: [opOf('seat.add', { id: S1 })] }, 'ops.0.id', 'id'],
    ['an op with a bad group', { ops: [opOf('seat.add', { g: S1 })] }, 'ops.0.g', 'id'],
    ['a time before 1970', { ops: [opOf('seat.add', { at: -1 })] }, 'ops.0.at', 'amount'],
    ['a time that is not whole', { ops: [opOf('seat.add', { at: 1.5 })] }, 'ops.0.at', 'amount'],
    ['a time as text', { ops: [opOf('seat.add', { at: '1' })] }, 'ops.0.at', 'type'],
    ['a missing field', { cursors: undefined }, 'cursors', 'type'],
    ['a negative cursor', { cursors: { [G]: -1 } }, 'cursors', 'amount'],
    ['a cursor that is not whole', { cursors: { [G]: 1.5 } }, 'cursors', 'amount'],
    ['a cursor that is no number', { cursors: { [G]: '4' } }, 'cursors', 'amount'],
    ['a cursor of no group', { cursors: { constructor: 1 } }, 'cursors', 'id'],
    ['cursors in a list', { cursors: [] }, 'cursors', 'type'],
    ['a tag of 15 characters', { tag: 'Zk3_aB-9xQ2mN7p' }, 'tag', 'invalid'],
    ['no word on who is signed in', { account: undefined }, 'account', 'type'],
    ['an account that is no id', { account: 'Zk3_aB-9xQ2mN7pL' }, 'account', 'id'],
    ['a negative account seq', { account_seq: -1 }, 'account_seq', 'amount'],
    ['an account rev that is not whole', { account_rev: 1.5 }, 'account_rev', 'amount'],
    ['no version', { client_version: '' }, 'client_version', 'invalid'],
    ['a version of 41 characters', { client_version: '1'.repeat(41) }, 'client_version', 'invalid'],
    ['a version with a line break', { client_version: '1.0\n' }, 'client_version', 'invalid'],
    ['a version with an accent', { client_version: '1.0\u{e9}' }, 'client_version', 'invalid'],
    ['too many groups off', { diag: { csp: 0, dirs: {}, sums: 1_001 } }, 'diag.sums', 'amount'],
    ['no word on the sums', { diag: { csp: 0, dirs: {} } }, 'diag.sums', 'missing'],
    ['too many violations', { diag: { csp: 1_001, dirs: {}, sums: 0 } }, 'diag.csp', 'amount'],
    [
      'too many violations of one directive',
      { diag: { csp: 1, dirs: { 'img-src': 1_001 }, sums: 0 } },
      'diag.dirs',
      'amount',
    ],
  ])('refuses %s with one issue', (_name, change, path, code) => {
    expect(issuesOf(change)).toEqual([{ path, code }]);
  });

  it.each(['0.1.12', '1.2.3-beta.4+build 5', 'x', '~'.repeat(40)])('takes the version %j', (v) => {
    expect(parsed({ client_version: v }).client_version).toBe(v);
  });

  it.each<[string, Record<string, unknown>, string, string]>([
    ['no kind', opOf('seat.add', { k: undefined }), 'k', 'kind'],
    ['a kind that is no text', opOf('seat.add', { k: 7 }), 'k', 'kind'],
    [
      'a 41-grapheme name',
      creating({ seat: { id: S1, name: 'x'.repeat(41) } }),
      'create.seat.name',
      'too_long',
    ],
    ['a blank name', creating({ seat: { id: S1, name: ' ' } }), 'create.seat.name', 'name_invalid'],
    [
      'a name with a bad id',
      creating({ seat: { id: G, name: 'Ana' } }),
      'create.seat.id',
      'seat_id',
    ],
    ['a new kind of group', creating({ kind: 'club' }), 'create.kind', 'enum'],
    [
      'a new group with a 21-character secret',
      creating({ link: SECRET.slice(1) }),
      'create.link',
      'invalid',
    ],
    ['a new group without a link', creating({ link: null }), 'create.link', 'type'],
    ['a new key in a new group', creating({ extra: 1 }), 'create', 'unknown_key'],
    ['a new group without a state', opOf('group.create', { s: undefined }), 's', 'missing'],
    ['settings in a list', opOf('group.set', { p: [] }), 'p', 'type'],
    ['a seat patch as text', opOf('seat.set', { p: 'x' }), 'p', 'type'],
    ['a bill without a state', opOf('expense.put', { s: undefined }), 's', 'missing'],
    ['a comment without a state', opOf('comment.add', { s: undefined }), 's', 'missing'],
    ['a new name without a state', opOf('seat.add', { s: undefined }), 's', 'missing'],
    ['an undo of a payment', opOf('undo', { ek: 'payment' }), 'ek', 'entity_kind'],
    ['an undo of a bill by a seat id', opOf('undo', { e: S1 }), 'e', 'id'],
    ['an undo of a seat by a UUID', opOf('undo', { ek: 'seat' }), 'e', 'id'],
    ['an undo to seq 0', opOf('undo', { u: 0 }), 'u', 'amount'],
    ['a restore to seq 1.5', opOf('version.restore', { u: 1.5 }), 'u', 'amount'],
    [
      'a 21-character secret before',
      opOf('link.set', { link: { from: SECRET.slice(1), to: null } }),
      'link.from',
      'invalid',
    ],
    [
      'a 21-character secret after',
      opOf('link.reset', { link: { from: null, to: SECRET.slice(1) } }),
      'link.to',
      'invalid',
    ],
    [
      'a reset to no link',
      opOf('link.reset', { link: { from: SECRET, to: null } }),
      'link.to',
      'invalid',
    ],
  ])('answers an op with %s on its own', (_name, op, path, code) => {
    expect(malformed(op)).toEqual([{ path, code }]);
  });

  it('answers an op with a new key, a bad epoch or a bad base on its own, whatever its kind', () => {
    for (const { k, ...op } of EVERY_KIND) {
      expect(malformed(opOf(k, { extra: 1 })), k).toEqual([{ path: '', code: 'unknown_key' }]);
      expect(malformed(opOf(k, { ep: 1.5 })), k).toEqual([{ path: 'ep', code: 'amount' }]);
      if (!('b' in op)) continue;
      for (const b of [-1, 1.5])
        expect(malformed(opOf(k, { b })), k).toEqual([{ path: 'b', code: 'amount' }]);
      expect(malformed(opOf(k, { b: undefined })), k).toEqual([{ path: 'b', code: 'missing' }]);
    }
  });

  it('takes a seat id only for a seat and a UUID only for the rest', () => {
    for (const { k, ...op } of EVERY_KIND) {
      if (!('e' in op) || 'ek' in op) continue;
      const [e, code] = k.startsWith('seat.') ? [uuid(9), 'seat_id'] : [S1, 'id'];
      expect(malformed(opOf(k, { e })), k).toEqual([{ path: 'e', code }]);
    }
  });

  it('refuses two ops with one id, whatever their kinds, because a result is found by its id', () => {
    const { id } = BILL;
    const twice = [{ path: 'ops.1', code: 'invalid' }];
    expect(issuesOf({ ops: [BILL, opOf('seat.add', { id })] })).toEqual(twice);
    const refused = [{ ...later, id }, opOf('seat.add', { id, ep: 0 })];
    for (const op of refused) {
      expect(issuesOf({ ops: [BILL, op] })).toEqual(twice);
      expect(issuesOf({ ops: [op, BILL] })).toEqual(twice);
    }
    expect(issuesOf({ ops: refused })).toEqual(twice);
    // One op sent twice breaks this rule and the next one, and is named once.
    expect(issuesOf({ ops: [BILL, BILL] })).toEqual(twice);
  });

  it('leaves a malformed op out of the rule of one op for each entity, and caps its issues', () => {
    const bad = { ...BILL, id: uuid(31), b: -1 };
    expect(parsed({ ops: [bad, BILL, { ...bad, id: uuid(32) }] }).ops.map((op) => op.k)).toEqual([
      'malformed',
      'expense.put',
      'malformed',
    ]);
    const many = { ...head(33), k: 'undo', link: {}, ...Object.fromEntries(creates(50).entries()) };
    expect(malformed(many).length).toBeLessThanOrEqual(20);
  });

  it('takes 500 cursors and refuses 501', () => {
    const of = (n: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [uuid(i), i]));
    expect(issuesOf({ cursors: of(500) })).toEqual([]);
    expect(issuesOf({ cursors: of(501) })).toEqual([{ path: 'cursors', code: 'too_long' }]);
  });

  it('counts the directives a browser reports for scripts and styles', () => {
    const dirs = { 'script-src-elem': 1, 'script-src-attr': 2, 'style-src-elem': 3 };
    expect(parsed({ diag: { csp: 6, dirs, sums: 0 } }).diag).toEqual({ csp: 6, dirs, sums: 0 });
  });

  it('drops a directive it does not know, whatever its value', () => {
    const dirs = JSON.parse('{"img-src": 3, "future-src": "x", "__proto__": 9}') as unknown;
    expect(parsed({ diag: { csp: 1_000, dirs, sums: 1_000 } }).diag).toEqual({
      csp: 1_000,
      dirs: { 'img-src': 3 },
      sums: 1_000,
    });
  });

  it('never puts a value that was sent into an issue', () => {
    const sentinel = 'SENTINEL-0199f2a0';
    const changes: Record<string, unknown>[] = [
      ...Object.keys(REQUEST).map((key) => ({ [key]: sentinel })),
      { [sentinel]: 1 },
      { cursors: { [sentinel]: 1 } },
      { cursors: { [G]: sentinel } },
      { diag: { csp: sentinel, dirs: sentinel, sums: 0 } },
      { diag: { csp: 1, dirs: { 'img-src': sentinel }, sums: 0 } },
      { diag: { csp: 1, dirs: {}, sums: sentinel } },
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
      const result = parseWith(SyncRequestSchema, { ...REQUEST, ...change });
      const own = result.ok
        ? result.value.ops.flatMap((op) => (op.k === 'malformed' ? op.issues : []))
        : result.issues;
      const text = JSON.stringify(own);
      expect(text).not.toContain(sentinel);
      expect(text).not.toContain(G);
      if (text !== '[]') refused += 1;
    }
    // The sentinel passes as a version, as one of the four states, which are checked later, and as
    // a kind this Worker does not take.
    expect(refused).toBe(changes.length - 1 - 4 - EVERY_KIND.length);
  });
});
