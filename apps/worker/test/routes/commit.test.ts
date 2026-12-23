import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { commitWrites, type Committed } from '../../src/write/commit';
import { emptyWriteSet, type GroupAfter, type NewOp, type WriteSet } from '../../src/write/types';
import { dumpAll, ledger } from '../helpers/db';
import { recordingDb } from '../helpers/fakes';
import { makeAccount, makeDevice, makeGrant, makeGroup, makeSeat } from '../helpers/world';

const NOW = TEST_EPOCH + 1_000;

/** Commits a write set with only some parts filled in. */
const commit = (parts: Partial<WriteSet>): Promise<Committed> =>
  commitWrites(ledger(), NOW, { ...emptyWriteSet(), ...parts });

/** The rows of a statement. */
async function rows(
  sql: string,
  ...values: (string | number)[]
): Promise<Record<string, unknown>[]> {
  const { results } = await env.LEDGER.prepare(sql)
    .bind(...values)
    .all();
  return results;
}

// A guard never leaves a row behind, whatever became of its batch.
afterEach(async () => {
  expect(await rows('SELECT * FROM batch_guard')).toEqual([]);
});

/** An op of an expense. */
function opOf(g: string, seq: number, change: Partial<NewOp> = {}): NewOp {
  return {
    g,
    seq,
    op_id: `op-${g}-${seq}`,
    kind: 'expense.put',
    entity_kind: 'expense',
    entity_id: `e${seq}`,
    rev: 1,
    prev_seq: null,
    undoes_seq: null,
    actor_seat_id: null,
    actor_kind: 'guest',
    device_id: null,
    state: `{"n":${seq}}`,
    patch: null,
    delta: null,
    client_at: null,
    created_at: NOW,
    schema_v: 1,
    bundle_id: null,
    ...change,
  };
}

/** The head of the entity an op made. */
function entityOf(op: NewOp, change: Partial<WriteSet['entityInserts'][number]> = {}) {
  return {
    group_id: op.g,
    id: op.entity_id,
    kind: op.entity_kind,
    rev: op.rev,
    last_seq: op.seq,
    last_op_id: op.op_id,
    created_seq: op.seq,
    deleted: 0,
    effect: null,
    file_ids: null,
    parent_id: null,
    ...change,
  };
}

/** The group after a write that brought it to a seq. */
function groupAfter(g: string, head: number, change: Partial<GroupAfter> = {}): GroupAfter {
  return {
    g,
    head_seq: head,
    name: 'Lakeside cabin',
    rev: 1,
    last_seq: 1,
    balances: '{"USD":{}}',
    link_secret: 'abcdefghijklmnopqrstuv',
    link_epoch: 1,
    join_epoch: 1,
    deleted_at: null,
    purge_after: null,
    last_activity_at: NOW,
    quota_day: '2026-10-15',
    quota_base_seq: 0,
    quota_bytes: 900,
    quota_guest_resets: 1,
    quota_account_resets: 2,
    quota_guest_deletes: 3,
    quota_account_deletes: 4,
    ...change,
  };
}

/** A seat after a change. */
function seatOf(g: string, id: string, change: Partial<WriteSet['seatInserts'][number]> = {}) {
  return {
    group_id: g,
    id,
    name: 'Cy',
    account_id: null,
    household: null,
    status: 'active',
    merged_into: null,
    rev: 2,
    last_seq: 2,
    created_seq: 2,
    created_op_id: 'op-2',
    claimed_at: null,
    ...change,
  };
}

/** A group that already has one op, one entity at revision 1 and one seat at revision 1. */
async function startedGroup(
  options: Parameters<typeof makeGroup>[0] = {},
): Promise<{ g: string; seat: string }> {
  const g = await makeGroup(options);
  const seat = await makeSeat(g);
  const op = opOf(g, 1);
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      "INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, actor_kind, state, patch, created_at) VALUES (?1, 1, ?2, 'expense.put', 'expense', 'e1', 1, 'guest', '{\"note\":\"SENTINEL\"}', '{\"note\":\"SENTINEL\"}', ?3)",
    ).bind(g, op.op_id, TEST_EPOCH),
    env.LEDGER.prepare(
      "INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, updated_at) VALUES (?1, 'e1', 'expense', 1, 1, ?2, 1, ?3)",
    ).bind(g, op.op_id, TEST_EPOCH),
    env.LEDGER.prepare('UPDATE groups SET head_seq = 1 WHERE id = ?1').bind(g),
  ]);
  return { g, seat };
}

/** A write of one new expense to a started group. */
function oneMore(g: string, del: 0 | 1 = 0): Partial<WriteSet> {
  const op = opOf(g, 2);
  return {
    heads: [{ g, h: 1, del }],
    ops: [op],
    entityInserts: [entityOf(op)],
    groupsAfter: [groupAfter(g, 2)],
  };
}

describe('a write', () => {
  it('lands whole: the op, its entity, the seats, the jobs, the counts and the group', async () => {
    const { g, seat } = await startedGroup();
    const { id: device } = await makeDevice();
    const [first, second] = [opOf(g, 2, { entity_id: 'e1', rev: 2, prev_seq: 1 }), opOf(g, 3)];
    await commit({
      jobsUp: [{ id: `gone:${g}`, kind: 'x', due_at: 1, group_id: g, ref_id: null, payload: null }],
    });
    const result = await commit({
      heads: [{ g, h: 1, del: 0 }],
      revs: [{ g, e: 'e1', r: 1 }],
      seatRevs: [{ g, e: seat, r: 1 }],
      ops: [first, second],
      entityInserts: [entityOf(second, { effect: '{"a":1}', parent_id: 'e1' })],
      entityUpdates: [entityOf(first, { kind: 'payment', created_seq: 9, deleted: 1 })],
      seatInserts: [seatOf(g, 'new-seat', { rev: 1 })],
      seatUpdates: [seatOf(g, seat, { household: 'h1' })],
      jobsUp: [
        { id: `notify:${g}`, kind: 'notify', due_at: 5, group_id: g, ref_id: null, payload: '{}' },
      ],
      jobsDel: [`gone:${g}`],
      deviceOps: { id: device, day: '2026-10-15', n: 2, bytes: 700 },
      groupsAfter: [groupAfter(g, 3, { name: 'Renamed' })],
    });
    expect(result).toBe('ok');
    expect(
      await rows(
        'SELECT seq, op_id, entity_id, rev, prev_seq, state FROM ops WHERE group_id = ?1 AND seq > 1',
        g,
      ),
    ).toEqual([
      { seq: 2, op_id: first.op_id, entity_id: 'e1', rev: 2, prev_seq: 1, state: '{"n":2}' },
      { seq: 3, op_id: second.op_id, entity_id: 'e3', rev: 1, prev_seq: null, state: '{"n":3}' },
    ]);
    // An entity's kind and first op never change.
    expect(
      await rows(
        'SELECT id, kind, rev, last_seq, created_seq, deleted, effect, parent_id, updated_at FROM entities WHERE group_id = ?1 ORDER BY id',
        g,
      ),
    ).toEqual([
      {
        id: 'e1',
        kind: 'expense',
        rev: 2,
        last_seq: 2,
        created_seq: 1,
        deleted: 1,
        effect: null,
        parent_id: null,
        updated_at: NOW,
      },
      {
        id: 'e3',
        kind: 'expense',
        rev: 1,
        last_seq: 3,
        created_seq: 3,
        deleted: 0,
        effect: '{"a":1}',
        parent_id: 'e1',
        updated_at: NOW,
      },
    ]);
    expect(
      await rows(
        'SELECT id, name, household, rev, created_at FROM seats WHERE group_id = ?1 ORDER BY id = ?2',
        g,
        seat,
      ),
    ).toEqual([
      { id: 'new-seat', name: 'Cy', household: null, rev: 1, created_at: NOW },
      { id: seat, name: 'Cy', household: 'h1', rev: 2, created_at: TEST_EPOCH },
    ]);
    expect(
      await rows('SELECT id, kind, due_at, created_at FROM jobs WHERE group_id = ?1', g),
    ).toEqual([{ id: `notify:${g}`, kind: 'notify', due_at: 5, created_at: NOW }]);
    expect(
      await rows('SELECT ops_day, ops_n, ops_bytes FROM devices WHERE id = ?1', device),
    ).toEqual([{ ops_day: '2026-10-15', ops_n: 2, ops_bytes: 700 }]);
    expect(await rows('SELECT name, head_seq FROM groups WHERE id = ?1', g)).toEqual([
      { name: 'Renamed', head_seq: 3 },
    ]);
  });

  it('makes a group, its first ops and its claimed name, with no guard but its key', async () => {
    const account = await makeAccount();
    const g = `new-${account}`;
    const set: Partial<WriteSet> = {
      groups: [
        {
          g,
          kind: 'group',
          name: 'Lakeside cabin',
          link_secret: 'x',
          created_by: account,
          created_at: NOW,
        },
      ],
      ops: [opOf(g, 1, { kind: 'group.create', entity_kind: 'group', entity_id: g })],
      seatInserts: [seatOf(g, 's1', { account_id: account, rev: 1, claimed_at: NOW })],
      groupsAfter: [groupAfter(g, 1)],
    };
    expect(await commit(set)).toBe('ok');
    expect(
      await rows('SELECT head_seq, created_by, created_at FROM groups WHERE id = ?1', g),
    ).toEqual([{ head_seq: 1, created_by: account, created_at: NOW }]);
    expect(await rows('SELECT account_id, claimed_at FROM seats WHERE group_id = ?1', g)).toEqual([
      { account_id: account, claimed_at: NOW },
    ]);
    const before = await dumpAll();
    expect(await commit(set)).toBe('unique');
    expect(await dumpAll()).toEqual(before);
  });

  it('puts statements in order, and leaves out those with nothing to do', async () => {
    const { g, seat } = await startedGroup();
    const db = recordingDb(ledger());
    const marker = (n: number): { sql: string; params: number[] } => ({
      sql: 'SELECT ?1 AS marker',
      params: [n],
    });
    const full: WriteSet = {
      ...emptyWriteSet(),
      ...oneMore(g),
      seatRevs: [{ g, e: seat, r: 1 }],
      revs: [{ g, e: 'e1', r: 1 }],
      endGrants: [g],
      first: [marker(1)],
      last: [marker(2)],
    };
    expect(await commitWrites(db, NOW, full)).toBe('ok');
    expect(db.calls).toHaveLength(1);
    const words = (db.calls[0] ?? []).map(({ sql }) => sql.split(/\s+/).slice(0, 3).join(' '));
    expect(words).toEqual([
      'SELECT ?1 AS',
      'INSERT INTO batch_guard',
      'INSERT INTO batch_guard',
      'INSERT INTO batch_guard',
      'INSERT INTO ops',
      'INSERT INTO entities',
      'UPDATE groups SET',
      'UPDATE guest_grants SET',
      'UPDATE devices SET',
      'SELECT ?1 AS',
    ]);
    const idle = recordingDb(ledger());
    expect(await commitWrites(idle, NOW, emptyWriteSet())).toBe('ok');
    const none = { id: 'device', day: '2026-10-15', n: 0, bytes: 0 };
    expect(await commitWrites(idle, NOW, { ...emptyWriteSet(), deviceOps: none })).toBe('ok');
    expect(idle.calls.flat()).toEqual([]);
  });

  it('runs at most 9 statements for 50 ops in one group', async () => {
    const { g } = await startedGroup();
    const { id: device } = await makeDevice();
    const ops = Array.from({ length: 50 }, (_, i) =>
      opOf(g, i + 2, i === 0 ? { entity_id: 'e1', rev: 2, prev_seq: 1 } : {}),
    );
    const [change, ...added] = ops as [NewOp, ...NewOp[]];
    const db = new CountingDb(ledger());
    const result = await commitWrites(db, NOW, {
      ...emptyWriteSet(),
      heads: [{ g, h: 1, del: 0 }],
      revs: [{ g, e: 'e1', r: 1 }],
      ops,
      entityInserts: added.map((op) => entityOf(op)),
      entityUpdates: [entityOf(change)],
      jobsUp: [
        { id: `n:${g}`, kind: 'notify', due_at: 1, group_id: g, ref_id: null, payload: null },
      ],
      deviceOps: { id: device, day: '2026-10-15', n: 50, bytes: 9 },
      groupsAfter: [groupAfter(g, 51)],
    });
    expect(result).toBe('ok');
    expect(db.usage.queries).toBeLessThanOrEqual(9);
  });

  it('splits ops whose JSON is large, so that no value nears the limit', async () => {
    const { g } = await startedGroup();
    // 3 bytes for each letter, so counting characters would not do.
    const state = JSON.stringify({ t: '\u{20ac}'.repeat(200_000) });
    const ops = [2, 3, 4, 5, 6].map((seq) => opOf(g, seq, { state }));
    const db = recordingDb(ledger());
    const set = {
      ...emptyWriteSet(),
      heads: [{ g, h: 1, del: 0 as const }],
      ops,
      groupsAfter: [groupAfter(g, 6)],
    };
    expect(await commitWrites(db, NOW, set)).toBe('ok');
    const sizes = (db.calls[0] ?? [])
      .filter(({ sql }) => sql.startsWith('INSERT INTO ops'))
      .map(({ params }) => new TextEncoder().encode(String(params[0])).byteLength);
    expect(sizes).toHaveLength(3);
    for (const size of sizes) expect(size).toBeLessThanOrEqual(1_500_000);
    expect(await rows('SELECT count(*) AS n FROM ops WHERE group_id = ?1', g)).toEqual([{ n: 6 }]);
  });
});

describe('a write of more than one value holds', () => {
  /** Text of n letters of 3 bytes each, so counting letters would not do. */
  const wide = (n: number): string => '\u{20ac}'.repeat(n);
  /** The bytes of each value that the statements starting so were given. */
  const sizesOf = (db: ReturnType<typeof recordingDb>, start: string): number[] =>
    db.calls
      .flat()
      .filter(({ sql }) => sql.startsWith(start))
      .map(({ params }) => new TextEncoder().encode(String(params[0])).byteLength);

  it('splits the balances of 20 groups', async () => {
    const groups = [];
    for (let i = 0; i < 20; i += 1) groups.push((await startedGroup()).g);
    // Balances are of plain letters; the name of a group is not.
    const balances = JSON.stringify({ USD: { a: 'x'.repeat(100_000) } });
    const name = wide(5_000);
    const db = recordingDb(ledger());
    const set: WriteSet = {
      ...emptyWriteSet(),
      heads: groups.map((g) => ({ g, h: 1, del: 0 })),
      groupsAfter: groups.map((g) => groupAfter(g, 2, { balances, name })),
    };
    expect(await commitWrites(db, NOW, set)).toBe('ok');
    const sizes = sizesOf(db, 'UPDATE groups');
    expect(sizes).toHaveLength(2);
    for (const size of sizes) expect(size).toBeLessThanOrEqual(1_500_000);
    const [last] = await rows(
      'SELECT count(*) AS n FROM groups WHERE balances = ?1 AND name = ?2',
      balances,
      name,
    );
    expect(last).toEqual({ n: 20 });
  });

  it('splits every other list that can grow, and nothing of it is lost', async () => {
    const { g, seat } = await startedGroup();
    const { g: h } = await startedGroup();
    const account = await makeAccount();
    const text = wide(140_000);
    const five = [2, 3, 4, 5, 6];
    const db = recordingDb(ledger());
    const set: WriteSet = {
      ...emptyWriteSet(),
      heads: [
        { g, h: 1, del: 0 },
        { g: h, h: 1, del: 0 },
      ],
      ops: five.map((seq) => opOf(g, seq)),
      entityInserts: five.map((seq) => entityOf(opOf(g, seq), { effect: text })),
      seatInserts: five.map((n) => seatOf(g, `seat-${n}`, { name: text })),
      seatUpdates: [
        ...[1, 2, 3, 4].map((n) => seatOf(g, `nobody-${n}`, { name: text })),
        seatOf(g, seat, { name: text }),
      ],
      jobsUp: five.map((n) => ({
        id: `wide-${g}-${n}`,
        kind: 'x',
        due_at: 1,
        group_id: g,
        ref_id: null,
        payload: text,
      })),
      events: five.map((n) => ({
        a: account,
        k: n - 1,
        kind: 'device.signin' as const,
        device_id: null,
        payload: text,
      })),
      groupsAfter: [groupAfter(g, 6)],
    };
    expect(await commitWrites(db, NOW, set)).toBe('ok');
    for (const start of [
      'INSERT INTO entities ',
      'INSERT INTO seats ',
      'INSERT INTO jobs ',
      'INSERT INTO account_events ',
      'UPDATE seats ',
    ])
      expect(sizesOf(db, start), start).toHaveLength(2);
    for (const size of sizesOf(db, '')) expect(size).toBeLessThanOrEqual(1_500_000);
    expect(
      await rows('SELECT count(*) AS n FROM entities WHERE group_id = ?1 AND effect = ?2', g, text),
    ).toEqual([{ n: 5 }]);
    expect(
      await rows('SELECT count(*) AS n FROM seats WHERE group_id = ?1 AND name = ?2', g, text),
    ).toEqual([{ n: 6 }]);
    // The events of one account are numbered across the parts, and counted once.
    expect(
      await rows('SELECT seq FROM account_events WHERE account_id = ?1 ORDER BY seq', account),
    ).toEqual([1, 2, 3, 4, 5].map((seq) => ({ seq })));
    expect(await rows('SELECT event_seq FROM accounts WHERE id = ?1', account)).toEqual([
      { event_seq: 5 },
    ]);
  });
});

describe('a write to a group that nothing guards', () => {
  const PARTS: [string, (g: string, seat: string) => Partial<WriteSet>][] = [
    ['ops', (g) => ({ ops: [opOf(g, 2)] })],
    ['entityInserts', (g) => ({ entityInserts: [entityOf(opOf(g, 2))] })],
    ['entityUpdates', (g) => ({ entityUpdates: [entityOf(opOf(g, 1))] })],
    ['seatInserts', (g) => ({ seatInserts: [seatOf(g, 'new')] })],
    ['seatUpdates', (g, seat) => ({ seatUpdates: [seatOf(g, seat)] })],
    ['groupsAfter', (g) => ({ groupsAfter: [groupAfter(g, 2)] })],
    ['endGrants', (g) => ({ endGrants: [g] })],
    ['rewrites', (g) => ({ rewrites: [{ g, s: 1, state: '{}', patch: null }] })],
  ];

  it.each(PARTS)('is refused before anything is written: %s', async (_name, part) => {
    // A group that is being erased, which a guard would have refused, beside one that is guarded.
    const { g, seat } = await startedGroup({ purgingAt: 5 });
    const { g: guarded } = await startedGroup();
    const before = await dumpAll();
    const db = recordingDb(ledger());
    const set = { ...emptyWriteSet(), heads: [{ g: guarded, h: 1, del: 0 as const }] };
    await expect(commitWrites(db, NOW, { ...set, ...part(g, seat) })).rejects.toMatchObject({
      code: 'unguarded_write',
    });
    expect(db.calls).toEqual([]);
    expect(await dumpAll()).toEqual(before);
  });
});

describe('a write planned on what is no longer true', () => {
  /** What has changed, and the write that did not know. */
  const CASES: [string, 'guard' | 'unique', () => Promise<Partial<WriteSet>>][] = [
    [
      'a moved head',
      'guard',
      async () => {
        const { g } = await startedGroup();
        return { ...oneMore(g), heads: [{ g, h: 0, del: 0 }] };
      },
    ],
    [
      'a group that is gone',
      'guard',
      async () => {
        const { g } = await startedGroup();
        return {
          ...oneMore(g),
          heads: [
            { g, h: 1, del: 0 },
            { g: 'gone', h: 0, del: 0 },
          ],
        };
      },
    ],
    [
      'a moved entity',
      'guard',
      async () => {
        const { g } = await startedGroup();
        return { ...oneMore(g), revs: [{ g, e: 'e1', r: 2 }] };
      },
    ],
    [
      'a moved seat',
      'guard',
      async () => {
        const { g, seat } = await startedGroup();
        return { ...oneMore(g), seatRevs: [{ g, e: seat, r: 2 }] };
      },
    ],
    ['a deleted group', 'guard', async () => oneMore((await startedGroup({ deletedAt: 5 })).g)],
    [
      'a group being erased, even for a write to a deleted one',
      'guard',
      async () => oneMore((await startedGroup({ deletedAt: 5, purgingAt: 6 })).g, 1),
    ],
    [
      'an entity that exists',
      'unique',
      async () => {
        const { g } = await startedGroup();
        const op = opOf(g, 2, { entity_id: 'e1' });
        return { ...oneMore(g), ops: [op], entityInserts: [entityOf(op)] };
      },
    ],
    [
      'an op number that is taken',
      'unique',
      async () => {
        const { g } = await startedGroup();
        return { ...oneMore(g), ops: [opOf(g, 1, { op_id: 'other' })] };
      },
    ],
  ];

  it.each(CASES)('says for %s that a %s refused it, and changes nothing', async (_, why, make) => {
    const account = await makeAccount();
    const { id: device } = await makeDevice();
    const set: Partial<WriteSet> = {
      ...(await make()),
      jobsUp: [{ id: 'never', kind: 'x', due_at: 1, group_id: null, ref_id: null, payload: null }],
      events: [{ a: account, k: 1, kind: 'device.signin', device_id: null, payload: null }],
      deviceOps: { id: device, day: '2026-10-15', n: 1, bytes: 9 },
      first: [{ sql: 'UPDATE accounts SET rev = 9 WHERE id = ?1', params: [account] }],
    };
    const before = await dumpAll();
    expect(await commit(set)).toBe(why);
    expect(await dumpAll()).toEqual(before);
  });

  it('lands on a deleted group only when it may', async () => {
    const { g } = await startedGroup({ deletedAt: 5 });
    expect(await commit(oneMore(g, 1))).toBe('ok');
    expect(await rows('SELECT head_seq FROM groups WHERE id = ?1', g)).toEqual([{ head_seq: 2 }]);
  });

  it('throws every other failure, and changes nothing', async () => {
    const { g } = await startedGroup();
    const before = await dumpAll();
    const wrong = { sql: 'SELECT nothing FROM nowhere', params: [] };
    await expect(commit({ ...oneMore(g), last: [wrong] })).rejects.toMatchObject({
      name: 'DbError',
    });
    expect(await dumpAll()).toEqual(before);
  });
});

describe('what goes with a write', () => {
  it('numbers the events of an account one after the other', async () => {
    const [a, b] = [await makeAccount(), await makeAccount()];
    const event = (account: string, k: number): WriteSet['events'][number] => ({
      a: account,
      k,
      kind: 'device.signin',
      device_id: null,
      payload: `{"k":${k}}`,
    });
    expect(await commit({ events: [event(a, 1), event(a, 2), event(b, 1)] })).toBe('ok');
    expect(await commit({ events: [event(a, 1), event('gone', 1)] })).toBe('ok');
    const seqs = await rows(
      'SELECT seq, payload, created_at FROM account_events WHERE account_id = ?1 ORDER BY seq',
      a,
    );
    expect(seqs).toEqual([
      { seq: 1, payload: '{"k":1}', created_at: NOW },
      { seq: 2, payload: '{"k":2}', created_at: NOW },
      { seq: 3, payload: '{"k":1}', created_at: NOW },
    ]);
    expect(
      await rows('SELECT event_seq FROM accounts WHERE id IN (?1, ?2) ORDER BY event_seq', a, b),
    ).toEqual([{ event_seq: 1 }, { event_seq: 3 }]);
    expect(await rows("SELECT * FROM account_events WHERE account_id = 'gone'")).toEqual([]);
  });

  it('redacts an op by its text and its time alone', async () => {
    const { g } = await startedGroup();
    const [before] = await rows('SELECT * FROM ops WHERE group_id = ?1 AND seq = 1', g);
    const state = JSON.stringify({ note: '' });
    const heads: WriteSet['heads'] = [{ g, h: 1, del: 0 }];
    expect(await commit({ heads, rewrites: [{ g, s: 1, state, patch: null }] })).toBe('ok');
    const [after] = await rows('SELECT * FROM ops WHERE group_id = ?1 AND seq = 1', g);
    expect(after).toEqual({ ...before, state, patch: null, redacted_at: NOW });
  });

  it('never touches what only other work may write', async () => {
    const account = await makeAccount();
    const g = await makeGroup();
    const seat = await makeSeat(g, { account });
    await env.LEDGER.prepare(
      "UPDATE groups SET epoch = 4, bulk_job = 'b', receipt_bytes = 7, created_by = 'c' WHERE id = ?1",
    )
      .bind(g)
      .run();
    const extra = {
      epoch: 9,
      purging_at: 9,
      bulk_job: 'x',
      receipt_bytes: 9,
      kind: 'x',
      created_by: 'x',
    };
    expect(
      await commit({
        heads: [{ g, h: 0, del: 0 }],
        seatUpdates: [seatOf(g, seat, { account_id: null, status: 'removed', merged_into: 'x' })],
        groupsAfter: [{ ...groupAfter(g, 3), ...extra }],
      }),
    ).toBe('ok');
    expect(
      await rows(
        'SELECT epoch, purging_at, bulk_job, receipt_bytes, kind, created_by, head_seq FROM groups WHERE id = ?1',
        g,
      ),
    ).toEqual([
      {
        epoch: 4,
        purging_at: null,
        bulk_job: 'b',
        receipt_bytes: 7,
        kind: 'group',
        created_by: 'c',
        head_seq: 3,
      },
    ]);
    expect(
      await rows('SELECT account_id, status, merged_into, rev FROM seats WHERE group_id = ?1', g),
    ).toEqual([{ account_id: account, status: 'active', merged_into: null, rev: 2 }]);
  });

  it('stops the notices of guests whose link was reset', async () => {
    const { g, seat } = await startedGroup();
    const guest = await makeDevice({ endpoint: 'https://push.example/x' });
    await makeGrant(guest.id, g, seat);
    await env.LEDGER.prepare("UPDATE guest_grants SET notify = '{}' WHERE device_id = ?1")
      .bind(guest.id)
      .run();
    const reset: Partial<WriteSet> = {
      heads: [{ g, h: 1, del: 0 }],
      groupsAfter: [groupAfter(g, 1, { link_epoch: 2 })],
      endGrants: [g],
    };
    expect(await commit(reset)).toBe('ok');
    expect(await rows('SELECT notify FROM guest_grants WHERE device_id = ?1', guest.id)).toEqual([
      { notify: null },
    ]);
    expect(await rows('SELECT push_endpoint FROM devices WHERE id = ?1', guest.id)).toEqual([
      { push_endpoint: null },
    ]);
  });
});
