import { env } from 'cloudflare:workers';
import { newEntityId, type PhoneOp } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { person, visitor, type Who } from '../helpers/apply';
import {
  adds,
  bill,
  comments,
  creates,
  op,
  puts,
  renames,
  restores,
  seatNo,
  SECRET,
  TODAY,
  TRIP,
  undoes,
  uuid,
} from '../helpers/plan';
import { ANY_NAMES, given, log, sync } from '../helpers/sync';

const rng = seededRng(77);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);
const [S0, S1, GONE, NOBODY] = [seatNo(0), seatNo(1), seatNo(900), seatNo(901)] as const;
const [NEXT, OTHER] = ['B'.repeat(22), 'D'.repeat(22)] as const;
/** The groups of the world: 50, each a copy of the first. */
const GROUPS = 50;

beforeEach(() => given(ANY_NAMES));
afterEach(() => overrideDeps(null));

const run = (sql: string, ...params: unknown[]): Promise<unknown> =>
  env.LEDGER.prepare(sql)
    .bind(...params)
    .run();

/** What the last request read, as the database counts it. To write the count reads a row more. */
function readLast(): number {
  const { rr = 0, rw = 0 } = log.requests.at(-1) ?? {};
  return rr - rw;
}

/** The world: Ana and a guest in 50 large old groups, and what the ops of the cases name in them. */
type World = { ana: Who; guest: Who; groups: string[]; e: string; c: string; d: string };
let world: World;

/** The ids of the ops that a phone could send again, different in every group. */
const sent = (i: number, what: 'create' | 'name' | 'bill' | 'comment' | 'edit' | 'set'): string =>
  uuid(i * 8 + ['create', 'name', 'bill', 'comment', 'edit', 'set'].indexOf(what), 0xb);

/** Copies the rows of a table that belong to the first group to all the others. */
async function copyRows(table: string, column: string, from: string, to: string[]): Promise<void> {
  // eslint-disable-next-line pitchkin/no-joined-sql -- a table's name cannot be bound, and this one is written above
  const info = await env.LEDGER.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  const columns = info.results.map(({ name }) => name);
  const picked = columns.map((name) => (name === column ? 'c.value' : `t.${name}`));
  // eslint-disable-next-line pitchkin/no-joined-sql -- the names of tables and columns cannot be bound; they come from the schema
  const copy = `INSERT INTO ${table} (${columns.join(', ')}) SELECT ${picked.join(', ')}
    FROM ${table} t CROSS JOIN json_each(?2) c WHERE t.${column} = ?1`;
  await run(copy, from, JSON.stringify(to));
}

/**
 * Makes the world. Each group has 200 names and one that left, 630 guests of its link, a bill that was
 * changed 300 times, a comment on it, a bill that was deleted, and settings that were changed once.
 */
async function build(): Promise<World> {
  const [g, e, c, d, ana] = [newId(), newId(), newId(), newId(), await person()];
  const first = [
    { ...creates(g), id: newId() },
    adds(S1, 'Bo', { g }),
    puts(e, 0, bill(e, [S0, S1]), { g }),
    comments(c, e, { g }),
    puts(d, 0, bill(d, [S0, S1]), { g }),
  ];
  const then = [
    op('expense.delete', { g, e: d, b: 1 }),
    op('group.set', { g, b: 1, p: { name: 'Mine' } }),
  ];
  for (const ops of [first, then])
    expect((await sync(ana, { ops })).results.filter(({ status }) => status !== 200)).toEqual([]);
  // Ops 1 to 9 are there. The bill's 300 changes are the ops 10 to 309.
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
      INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind, state, delta, created_at)
      SELECT o.group_id, 9 + i, printf('0199f2a0-0000-7000-8000-e%011x', i), 'expense.put', 'expense', o.entity_id, 1 + i,
        CASE i WHEN 1 THEN 5 ELSE 8 + i END, 'account', o.state, '{}', o.created_at
      FROM n CROSS JOIN ops o WHERE o.group_id = ?1 AND o.seq = 5`,
    ).bind(g),
    env.LEDGER.prepare(
      'UPDATE entities SET rev = 301, last_seq = 309 WHERE group_id = ?1 AND id = ?2',
    ).bind(g, e),
    env.LEDGER.prepare('UPDATE groups SET head_seq = 309 WHERE id = ?1').bind(g),
    env.LEDGER.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 199)
      INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
      SELECT ?1, printf('s%09d', i), 'Name ' || i, 'active', 4, 4, 'made-' || i, ?2 FROM n`,
    ).bind(g, TEST_EPOCH),
    env.LEDGER.prepare(
      `INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
      VALUES (?1, ?2, 'Gone', 'removed', 4, 4, 'made-gone', ?3)`,
    ).bind(g, GONE, TEST_EPOCH),
    env.LEDGER.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 629)
      INSERT INTO devices (id, secret_hash, kind, label, locale, created_at, last_seen_at, expires_at)
      SELECT 'crowd-' || i, x'00', 'guest', 'Phone', 'en', ?1, ?1, ?1 + 86400000 FROM n`,
    ).bind(TEST_EPOCH),
    env.LEDGER.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 629)
      INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, notify, created_at)
      SELECT 'crowd-' || i, ?1, ?2, 1, '{}', ?3 FROM n`,
    ).bind(g, S1, TEST_EPOCH),
  ]);
  const guest = await visitor(g, S1);
  const groups = [g, ...Array.from({ length: GROUPS - 1 }, newId)];
  const others = groups.slice(1);
  await copyRows('groups', 'id', g, others);
  for (const table of ['seats', 'ops', 'entities', 'guest_grants'])
    await copyRows(table, 'group_id', g, others);
  // What a phone could send again has an id of its own in each group.
  const ids = JSON.stringify(
    groups.flatMap((at, i) =>
      (
        [
          ['create', 1],
          ['name', 4],
          ['bill', 5],
          ['comment', 6],
          ['set', 9],
          ['edit', 309],
        ] as const
      ).map(([what, s]) => ({ g: at, s, id: sent(i, what) })),
    ),
  );
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      `UPDATE ops SET op_id = c.value->>'id' FROM json_each(?1) AS c
      WHERE ops.group_id = c.value->>'g' AND ops.seq = c.value->>'s'`,
    ).bind(ids),
    env.LEDGER.prepare(
      `UPDATE entities SET last_op_id = c.value->>'id' FROM json_each(?1) AS c
      WHERE entities.group_id = c.value->>'g' AND entities.last_seq = c.value->>'s'`,
    ).bind(ids),
    env.LEDGER.prepare(
      `UPDATE seats SET created_op_id = c.value->>'id' FROM json_each(?1) AS c
      WHERE seats.group_id = c.value->>'g' AND seats.id = ?2 AND c.value->>'s' = 4`,
    ).bind(ids, S1),
  ]);
  return { ana, guest, groups, e, c, d };
}

beforeAll(async () => {
  given();
  // The statements below name the day of the tests' clock.
  expect(TODAY).toBe('2026-10-15');
  world = await build();
});

/** How much the refusal of one op may read above an idle sync, by what the planner has to see for it. */
const MOST = {
  /** The thing itself with the op that made it what it is, and one more that it points to. */
  own: 8,
  /** That and the few ops of a thing that somebody else changed since. */
  other: 12,
  /** That and every name of the group: 200, the one that left, and the search. */
  names: 8 + 204,
  /** A group that was made before is sent to its phone from the start: the first rows of its page. */
  load: 20,
};
/** The most that all conflicts of one request read of what happened since, whatever their number. */
const SINCE = 2_800;

/** What a case does to the world before its request, and how that is taken back. */
const STATES = {
  deleted: [
    'UPDATE groups SET deleted_at = 5, purge_after = 9000000000000',
    'UPDATE groups SET deleted_at = NULL, purge_after = NULL',
  ],
  spent: [
    `UPDATE devices SET ops_day = '2026-10-15', ops_n = 1000`,
    'UPDATE devices SET ops_n = 0',
  ],
  bytes: [
    `UPDATE devices SET ops_day = '2026-10-15', ops_bytes = 4194304`,
    'UPDATE devices SET ops_bytes = 0',
  ],
  full: [
    `UPDATE groups SET quota_day = '2026-10-15', quota_base_seq = head_seq - 2000`,
    'UPDATE groups SET quota_day = NULL, quota_base_seq = NULL',
  ],
  heavy: [
    `UPDATE groups SET quota_day = '2026-10-15', quota_base_seq = head_seq, quota_bytes = 16777216`,
    'UPDATE groups SET quota_day = NULL, quota_base_seq = NULL, quota_bytes = 0',
  ],
  resets: [
    `UPDATE groups SET quota_day = '2026-10-15', quota_base_seq = head_seq, quota_guest_resets = 10, quota_account_resets = 20`,
    'UPDATE groups SET quota_day = NULL, quota_base_seq = NULL, quota_guest_resets = 0, quota_account_resets = 0',
  ],
  deletes: [
    `UPDATE groups SET quota_day = '2026-10-15', quota_base_seq = head_seq, quota_guest_deletes = 10, quota_account_deletes = 20`,
    'UPDATE groups SET quota_day = NULL, quota_base_seq = NULL, quota_guest_deletes = 0, quota_account_deletes = 0',
  ],
  bulk: ["UPDATE groups SET bulk_job = 'job'", 'UPDATE groups SET bulk_job = NULL'],
  rich: [
    `UPDATE groups SET balances = '{"USD":{"s000000000":9007199254740000,"s000000001":-9007199254740000}}'`,
    "UPDATE groups SET balances = '{}'",
  ],
  many: [
    `UPDATE groups SET balances = (SELECT json_group_object(value, json_object('s000000000', 1, 's000000001', -1)) FROM json_each('["AED","AUD","BRL","CAD","CHF","CNY","CZK","DKK","EUR","GBP","HKD","HUF","INR","JPY","KRW","MXN","NOK","NZD","PLN","SEK"]'))`,
    "UPDATE groups SET balances = '{}'",
  ],
  restored: ['UPDATE groups SET epoch = 2', 'UPDATE groups SET epoch = 1'],
} as const;

/** One way to be refused: who sends what to each group, what the answer is, and what it may read. */
type Case = {
  /** The op for group number i. */
  op: (w: World, g: string, i: number) => PhoneOp;
  want: string;
  most?: keyof typeof MOST | 'since';
  who?: 'guest';
  state?: keyof typeof STATES;
  /** A way out, which is planned also past the rows of the day. */
  way?: true;
};

const raw = (fields: object): PhoneOp => fields as unknown as PhoneOp;
const link = (k: string, g: string, from: string | null, to: string | null): PhoneOp =>
  op(k, { g, link: { from, to } });
const newBill = (g: string, state?: (e: string) => object): PhoneOp => {
  const e = newId();
  return puts(e, 0, state ? state(e) : bill(e, [S0, S1]), { g });
};

/** Every refusal the planner knows, by the kind of op, and the replays beside them. */
const CASES: Record<string, Case> = {
  // Any kind.
  'a group of others': { op: () => newBill(newId()), want: 'not_found' },
  'an op that is not whole': {
    op: (_w, g) => raw({ ...op('expense.put', { g, b: 0 }), e: 'no id' }),
    want: 'invalid',
  },
  'a kind from later': {
    op: (_w, g) => op('seat.merge', { g, e: S1, b: 1 }),
    want: 'kind_not_supported',
  },
  'a deleted group': { op: (_w, g) => newBill(g), want: 'group_deleted', state: 'deleted' },
  'no changes left for the device': {
    op: (_w, g) => newBill(g),
    want: 'daily_cap',
    state: 'spent',
  },
  'no bytes left for the device': { op: (_w, g) => newBill(g), want: 'daily_cap', state: 'bytes' },
  'no changes left for the group': {
    op: (_w, g) => newBill(g),
    want: 'group_daily_cap',
    state: 'full',
  },
  'no bytes left for the group': {
    op: (_w, g) => newBill(g),
    want: 'group_daily_cap',
    state: 'heavy',
  },
  'a group restored from a copy': {
    op: ({ e }, g) => puts(e, 301, bill(e, [S0]), { g }),
    want: 'conflict',
    state: 'restored',
  },

  // group.create
  'create: by a guest': {
    op: () => ({ ...creates(newId()), id: newId() }),
    want: 'forbidden',
    who: 'guest',
  },
  'create: an id that is taken': {
    op: (_w, g) => ({ ...creates(g), id: newId() }),
    want: 'id_taken',
  },
  'create: sent again': {
    op: (_w, g, i) => ({ ...creates(g), id: sent(i, 'create') }),
    want: 'replay',
    most: 'load',
  },
  'create: no changes left': {
    op: () => ({ ...creates(newId()), id: newId() }),
    want: 'daily_cap',
    state: 'spent',
  },
  'create: settings that are wrong': {
    op: () => ({ ...creates(newId(), { s: { ...TRIP, cur: 'usd' } }), id: newId() }),
    want: 'invalid',
  },
  'create: a split with a stranger': {
    op: () => ({
      ...creates(newId(), { s: { ...TRIP, defSplit: { m: 'shares', w: { [S1]: 1 } } } }),
      id: newId(),
    }),
    want: 'seat_unknown',
  },
  'create: a picture': {
    op: () => ({ ...creates(newId(), { s: { ...TRIP, av: newId() } }), id: newId() }),
    want: 'file_not_ready',
  },

  // seat.add
  'name: an id that is taken': { op: (_w, g) => adds(S1, 'Bo', { g }), want: 'id_taken' },
  'name: sent again': {
    op: (_w, g, i) => adds(S1, 'Bo', { g, id: sent(i, 'name') }),
    want: 'replay',
  },
  'name: no name': { op: (_w, g) => adds(seatNo(500), '', { g }), want: 'invalid' },
  'name: one too many': {
    op: (_w, g) => adds(seatNo(500), 'Di', { g }),
    want: 'seat_cap',
    most: 'names',
  },

  // expense.put that makes a bill
  'bill: an id that is taken': {
    op: ({ e }, g) => puts(e, 0, bill(e, [S0]), { g }),
    want: 'id_taken',
  },
  'bill: sent again': {
    op: ({ e }, g, i) => puts(e, 0, bill(e, [S0]), { g, id: sent(i, 'bill') }),
    want: 'replay',
  },
  'bill: a state that is wrong': {
    op: (_w, g) => newBill(g, (e) => ({ ...bill(e, [S0, S1]), tot: 999 })),
    want: 'invalid',
  },
  'bill: a name nobody has': {
    op: (_w, g) => newBill(g, (e) => bill(e, [S0, NOBODY])),
    want: 'seat_unknown',
    most: 'names',
  },
  'bill: a name that left': {
    op: (_w, g) => newBill(g, (e) => bill(e, [S0, GONE])),
    want: 'seat_inactive',
    most: 'names',
  },
  'bill: a file': {
    op: (_w, g) => newBill(g, (e) => ({ ...bill(e, [S0, S1]), files: [newId()] })),
    want: 'file_not_ready',
    most: 'names',
  },
  'bill: one currency too many': {
    op: (_w, g) => newBill(g, (e) => bill(e, [S0, S1], { cur: 'USD' })),
    want: 'currency_cap',
    most: 'names',
    state: 'many',
  },
  'bill: a balance too large': {
    op: (_w, g) => newBill(g, (e) => bill(e, [S0, S1], { tot: 1_000_000 })),
    want: 'balance_cap',
    most: 'names',
    state: 'rich',
  },

  // expense.put that changes a bill, expense.delete
  'change: a bill that never was': {
    op: (_w, g) => {
      const e = newId();
      return puts(e, 1, bill(e, [S0]), { g });
    },
    want: 'target_missing',
  },
  'change: a bill that was deleted': {
    op: ({ d }, g) => puts(d, 2, bill(d, [S0]), { g }),
    want: 'target_missing',
  },
  'change: sent again': {
    op: ({ e }, g, i) => puts(e, 300, bill(e, [S0]), { g, id: sent(i, 'edit') }),
    want: 'replay',
  },
  'change: the id of the op before, for something else': {
    op: ({ e }, g, i) => puts(e, 7, bill(e, [S0]), { g, id: sent(i, 'edit') }),
    want: 'id_taken',
  },
  'change: 300 revisions behind': {
    op: ({ e }, g) => puts(e, 1, bill(e, [S0]), { g }),
    want: 'conflict busy',
    most: 'since',
  },
  'change: a state that is wrong': {
    op: ({ e }, g) => puts(e, 301, { ...bill(e, [S0, S1]), tot: 999 }, { g }),
    want: 'invalid',
  },
  'change: a name nobody has': {
    op: ({ e }, g) => puts(e, 301, bill(e, [S0, NOBODY]), { g }),
    want: 'seat_unknown',
    most: 'names',
  },
  'delete: a bill that never was': {
    op: (_w, g) => op('expense.delete', { g, e: newId(), b: 1 }),
    want: 'target_missing',
  },
  'delete: a bill that was deleted': {
    op: ({ d }, g) => op('expense.delete', { g, e: d, b: 2 }),
    want: 'target_missing',
  },
  'delete: 300 revisions behind': {
    op: ({ e }, g) => op('expense.delete', { g, e, b: 1 }),
    want: 'conflict busy',
    most: 'since',
  },

  // comment.add, comment.delete
  'comment: an id that is taken': { op: ({ c, e }, g) => comments(c, e, { g }), want: 'id_taken' },
  'comment: sent again': {
    op: ({ c, e }, g, i) => comments(c, e, { g, id: sent(i, 'comment') }),
    want: 'replay',
  },
  'comment: no text': {
    op: ({ e }, g) => op('comment.add', { g, e: newId(), s: { on: e, text: '' } }),
    want: 'invalid',
  },
  'comment: on a bill that never was': {
    op: (_w, g) => comments(newId(), newId(), { g }),
    want: 'target_missing',
    most: 'other',
  },
  'comment: on a bill that was deleted': {
    op: ({ d }, g) => comments(newId(), d, { g }),
    want: 'target_missing',
    most: 'other',
  },
  'comment: deleted where there is none': {
    op: (_w, g) => op('comment.delete', { g, e: newId(), b: 1 }),
    want: 'target_missing',
  },
  'comment: deleted on a revision that is not yet': {
    op: ({ c }, g) => op('comment.delete', { g, e: c, b: 4 }),
    want: 'conflict',
  },

  // group.set
  'settings: nothing to change': {
    op: (_w, g) => op('group.set', { g, b: 2, p: {} }),
    want: 'invalid',
  },
  "settings: a key that is not a phone's": {
    op: (_w, g) => op('group.set', { g, b: 2, p: { del: 1 } }),
    want: 'invalid',
  },
  'settings: nothing to change, on an old revision': {
    op: (_w, g) => op('group.set', { g, b: 1, p: {} }),
    want: 'invalid',
  },
  "settings: a key that is not a phone's, on an old revision": {
    op: (_w, g) => op('group.set', { g, b: 1, p: { del: 1 } }),
    want: 'invalid',
  },
  'settings: a revision that is not yet': {
    op: (_w, g) => op('group.set', { g, b: 7, p: { name: 'Ours' } }),
    want: 'conflict',
  },
  'settings: changed by somebody else since': {
    op: (_w, g) => op('group.set', { g, b: 1, p: { name: 'Ours' } }),
    want: 'conflict',
    most: 'other',
  },
  'settings: sent again': {
    op: (_w, g, i) => op('group.set', { g, b: 1, p: { name: 'Mine' }, id: sent(i, 'set') }),
    want: 'replay',
  },
  'settings: without a name': {
    op: (_w, g) => op('group.set', { g, b: 2, p: { name: null } }),
    want: 'invalid',
  },
  'settings: a currency that is none': {
    op: (_w, g) => op('group.set', { g, b: 2, p: { cur: 'usd' } }),
    want: 'invalid',
  },
  'settings: a split with a name nobody has': {
    op: (_w, g) =>
      op('group.set', { g, b: 2, p: { defSplit: { m: 'shares', w: { [NOBODY]: 1 } } } }),
    want: 'seat_unknown',
    most: 'names',
  },
  'settings: a picture': {
    op: (_w, g) => op('group.set', { g, b: 2, p: { av: newId() } }),
    want: 'file_not_ready',
  },
  'settings: no changes left': {
    op: (_w, g) => op('group.set', { g, b: 2, p: { name: 'Ours' } }),
    want: 'group_daily_cap',
    state: 'full',
  },

  // seat.set
  'rename: a name nobody has': {
    op: (_w, g) => renames(NOBODY, 1, { name: 'No' }, { g }),
    want: 'target_missing',
  },
  'rename: of somebody with an account': {
    op: (_w, g) => renames(S0, 2, { name: 'No' }, { g }),
    want: 'forbidden',
  },
  'rename: to nothing': { op: (_w, g) => renames(S1, 1, { name: null }, { g }), want: 'invalid' },
  "rename: a key that is not a phone's": {
    op: (_w, g) => renames(S1, 1, { st: 'removed' }, { g }),
    want: 'invalid',
  },
  'rename: a revision that is not yet': {
    op: (_w, g) => renames(S1, 5, { name: 'Bob' }, { g }),
    want: 'conflict',
  },
  'rename: in a deleted group': {
    op: (_w, g) => renames(S1, 1, { name: 'Bob' }, { g }),
    want: 'group_deleted',
    state: 'deleted',
  },

  // group.delete, group.restore
  'put away: on an old revision': {
    op: (_w, g) => op('group.delete', { g, b: 1 }),
    want: 'conflict',
    most: 'other',
  },
  'put away: while a job runs': {
    op: (_w, g) => op('group.delete', { g, b: 2 }),
    want: 'bulk_running',
    state: 'bulk',
  },
  'put away: no deletions left': {
    op: (_w, g) => op('group.delete', { g, b: 2 }),
    want: 'group_daily_cap',
    state: 'deletes',
  },
  'put away: what is put away': {
    op: (_w, g) => op('group.delete', { g, b: 2 }),
    want: 'group_deleted',
    state: 'deleted',
  },
  'bring back: what is there': {
    op: (_w, g) => op('group.restore', { g, b: 2 }),
    want: 'group_not_deleted',
    way: true,
  },
  'bring back: on an old revision': {
    op: (_w, g) => op('group.restore', { g, b: 1 }),
    want: 'conflict',
    most: 'other',
    state: 'deleted',
    way: true,
  },
  'bring back: no changes left for the device': {
    op: (_w, g) => op('group.restore', { g, b: 2 }),
    want: 'daily_cap',
    state: 'spent',
    way: true,
  },

  // undo, version.restore
  'undo: of what never was': {
    op: (_w, g) => ({ ...undoes('expense', newId(), 1, 5), g }),
    want: 'target_missing',
  },
  'undo: 300 revisions behind': {
    op: ({ e }, g) => ({ ...undoes('expense', e, 1, 5), g }),
    want: 'conflict busy',
    most: 'since',
  },
  'undo: of another op than the last': {
    op: ({ e }, g) => ({ ...undoes('expense', e, 301, 5), g }),
    want: 'conflict',
  },
  'undo: of a claim': {
    op: (_w, g) => ({ ...undoes('seat', S0, 2, 3), g }),
    want: 'not_undoable',
  },
  'go back: to what never was': {
    op: (_w, g) => ({ ...restores('expense', newId(), 1, 5), g }),
    want: 'target_missing',
  },
  'go back: 300 revisions behind': {
    op: ({ e }, g) => ({ ...restores('expense', e, 1, 5), g }),
    want: 'conflict busy',
    most: 'since',
  },
  'go back: to the op of another thing': {
    op: ({ e }, g) => ({ ...restores('expense', e, 301, 6), g }),
    want: 'target_missing',
    most: 'other',
  },
  'go back: to what it is': {
    op: ({ e }, g) => ({ ...restores('expense', e, 301, 308), g }),
    want: 'invalid',
    most: 'other',
  },

  // link.set, link.reset
  'link: reset to the link that is there': {
    op: (_w, g) => link('link.reset', g, SECRET, SECRET),
    want: 'invalid',
    way: true,
  },
  'link: reset that was done': {
    op: (_w, g) => link('link.reset', g, OTHER, SECRET),
    want: 'replay',
    way: true,
  },
  'link: reset from another link': {
    op: (_w, g) => link('link.reset', g, OTHER, NEXT),
    want: 'conflict',
    way: true,
  },
  'link: reset, no resets left': {
    op: (_w, g) => link('link.reset', g, SECRET, NEXT),
    want: 'group_daily_cap',
    state: 'resets',
    way: true,
  },
  'link: reset, no changes left for the device': {
    op: (_w, g) => link('link.reset', g, SECRET, NEXT),
    want: 'daily_cap',
    state: 'spent',
    way: true,
  },
  'link: reset, no bytes left for the device': {
    op: (_w, g) => link('link.reset', g, SECRET, NEXT),
    want: 'daily_cap',
    state: 'bytes',
    way: true,
  },
  'link: off from another link': {
    op: (_w, g) => link('link.set', g, OTHER, null),
    want: 'conflict',
    way: true,
  },
  'link: changed from another link': {
    op: (_w, g) => link('link.set', g, OTHER, NEXT),
    want: 'conflict',
  },
  'link: changed to what it is': {
    op: (_w, g) => link('link.set', g, OTHER, SECRET),
    want: 'replay',
  },
  'link: changed, no changes left for the group': {
    op: (_w, g) => link('link.set', g, SECRET, NEXT),
    want: 'group_daily_cap',
    state: 'full',
  },
};

/** What the answers of a request say, each kind once. */
function said(results: readonly object[]): string {
  const words = results.map((result) => {
    const { reason, code, replay, status } = result as Record<string, unknown>;
    return String(reason ?? code ?? (replay === 1 ? 'replay' : status));
  });
  return [...new Set(words)].join(' ');
}

/** Sends the op of a case to every group in one request and gives what was said and what was read. */
async function ask(name: string, rows: number): Promise<[string, number]> {
  const { op: make, who, state } = CASES[name] as Case;
  const from = who === 'guest' ? world.guest : world.ana;
  await run(`UPDATE devices SET rows_day = '2026-10-15', rows_n = ?1`, rows);
  if (state !== undefined) await run(STATES[state][0]);
  try {
    await sync(from);
    const idle = readLast();
    const ops = world.groups.map((g, i) => make(world, g, i));
    const { results } = await sync(from, { ops });
    expect(results).toHaveLength(GROUPS);
    expect(log.requests.at(-1)?.rw ?? 0).toBeLessThanOrEqual(1);
    return [said(results), readLast() - idle];
  } finally {
    if (state !== undefined) await run(STATES[state][1]);
  }
}

describe('50 ops that the planner refuses, one in each of 50 large old groups', () => {
  it.each(Object.keys(CASES))('%s', async (name) => {
    const { want, most = 'own' } = CASES[name] as Case;
    const [answer, rows] = await ask(name, 0);
    const bound = most === 'since' ? GROUPS * MOST.own + SINCE : GROUPS * MOST[most];
    expect([answer, rows <= bound ? 'in bounds' : rows]).toEqual([want, 'in bounds']);
  });
});

describe('50 ways out that the planner refuses, from a device past the rows of its day', () => {
  const ways = Object.keys(CASES).filter((name) => CASES[name]?.way === true);
  it.each(ways)('%s', async (name) => {
    const [answer, rows] = await ask(name, 100_000);
    // Of a group itself only the op of its settings is read, and nothing that happened since.
    expect([answer, rows <= GROUPS * 2 ? 'in bounds' : rows]).toEqual([
      CASES[name]?.want,
      'in bounds',
    ]);
  });

  it.each(Object.keys(CASES).filter((name) => CASES[name]?.way !== true))(
    'and nothing at all for %s',
    async (name) => {
      const [answer, rows] = await ask(name, 100_000);
      expect([answer, rows]).toEqual(['daily_cap', 0]);
    },
  );
});

// These land ops, so they come after everything that counts on the world as it was built.
describe('a limit that is used up closes what it is for, and nothing beside it', () => {
  /** Sends ops with a part of the world changed, and gives the answers and the ops that came back. */
  async function during(
    state: string | null,
    who: Who,
    ops: PhoneOp[],
  ): Promise<{ said: string[]; ops: { kind: string; state: unknown }[]; rows: number }> {
    await run(`UPDATE devices SET rows_day = '2026-10-15', rows_n = 0`);
    if (state !== null) await run(state);
    await sync(who);
    const idle = readLast();
    const cursors = Object.fromEntries([...new Set(ops.map(({ g }) => g))].map((g) => [g, 309]));
    const reply = await sync(who, { ops, cursors });
    return {
      said: reply.results.map((result) => said([result])),
      ops: reply.ops.map(({ kind, state: stored }) => ({ kind, state: stored })),
      rows: readLast() - idle,
    };
  }
  const many = Array.from({ length: 40 }, (_, i) => seatNo(i));

  it('only the resets of a group: a bill with many names lands beside the reset that does not', async () => {
    const g = world.groups[40] as string;
    const ops = [link('link.reset', g, SECRET, NEXT), newBill(g, (e) => bill(e, many))];
    const { said: answers } = await during(STATES.resets[0], world.ana, ops);
    expect(answers).toEqual(['group_daily_cap', '200']);
    await run(STATES.resets[1]);
  });

  it('only the changes of a group: the link is still turned off, and nobody is counted for it', async () => {
    const g = world.groups[41] as string;
    const ops = [newBill(g), link('link.set', g, SECRET, null)];
    const { said: answers, rows } = await during(STATES.full[0], world.ana, ops);
    expect(answers).toEqual(['group_daily_cap', '200']);
    expect(rows).toBeLessThan(40);
    await run(STATES.full[1]);
  });

  it('only the bytes of a device: one below the limit a bill lands, at it nothing does', async () => {
    const g = world.groups[42] as string;
    const below = `UPDATE devices SET ops_day = '2026-10-15', ops_n = 0, ops_bytes = 4194303`;
    const ops = (): PhoneOp[] => [newBill(g, (e) => bill(e, many)), newBill(g)];
    // The last change of a day is weighed only once it is made, and the one after it is refused.
    expect((await during(below, world.ana, ops())).said).toEqual(['200', 'daily_cap']);
    const { said: answers, rows } = await during(STATES.bytes[0], world.ana, ops());
    expect([answers, rows <= 2 * MOST.own]).toEqual([['daily_cap', 'daily_cap'], true]);
    await run(STATES.bytes[1]);
  });

  it('exactly one change left: a bill that names 40 people lands, and the next one waits', async () => {
    const g = world.groups[43] as string;
    const last = `UPDATE devices SET ops_day = '2026-10-15', ops_n = 999, ops_bytes = 0`;
    const ops = [newBill(g, (e) => bill(e, many)), newBill(g, (e) => bill(e, many))];
    const { said: answers, ops: came } = await during(last, world.ana, ops);
    expect(answers).toEqual(['200', 'daily_cap']);
    expect(came.map(({ kind }) => kind)).toEqual(['expense.put']);
    await run(STATES.spent[1]);
  });

  it('a comment, new settings and a deletion land without one name of the group being read', async () => {
    const g = world.groups[45] as string;
    const ops = [
      comments(newId(), world.e, { g }),
      op('group.set', { g, b: 2, p: { name: 'Ours' } }),
      op('comment.delete', { g, e: world.c, b: 1 }),
    ];
    const { said: answers, rows } = await during(null, world.ana, ops);
    expect([answers, rows < 40 ? 'few' : rows]).toEqual([['200', '200', '200'], 'few']);
  });

  it('a reset in a group that was put away tells how many guests it signed out', async () => {
    const g = world.groups[44] as string;
    const ops = [link('link.reset', g, SECRET, NEXT)];
    const { said: answers, ops: came } = await during(STATES.deleted[0], world.ana, ops);
    expect(answers).toEqual(['200']);
    // The 630 phones of the link and the guest of the world.
    expect(came).toEqual([{ kind: 'link.reset', state: { le: 2, ended: 631 } }]);
    await run(STATES.deleted[1]);
  });
});
