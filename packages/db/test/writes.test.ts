import { beforeEach, describe, expect, it } from 'vitest';
import type { OpRow } from '../src/rows';
import type { WriteEntityRow } from '../src/statements';
import { addAccount, addGroups, addOps, addSeat, NOW, op, read, run, sql } from './ledger';

/** An entity head as insertEntities and updateEntities take it. */
const entity = (id: string, fields: object = {}): object => ({
  group_id: 'g',
  id,
  kind: 'expense',
  rev: 1,
  last_seq: 1,
  last_op_id: 'g-op-1',
  created_seq: 1,
  deleted: 0,
  effect: '{"USD":{"s1":5}}',
  file_ids: '["f1"]',
  parent_id: 'p',
  updated_at: NOW,
  ...fields,
});

describe('the statements of a write', () => {
  beforeEach(async () => {
    for (const statement of [
      'DELETE FROM entities',
      'DELETE FROM ops',
      'DELETE FROM seats',
      'DELETE FROM groups',
      'DELETE FROM accounts',
    ])
      await sql(statement);
    await addGroups('g', 'h');
  });

  it('stores a group and a seat as they were given', async () => {
    const group = { kind: 'friend', name: 'Us', link_secret: 'secret', created_by: 'ana' };
    await run('insertGroups', [{ g: 'new', ...group, created_at: 5 }]);
    expect((await sql("SELECT * FROM groups WHERE id = 'new'")).results).toEqual([
      expect.objectContaining({ id: 'new', ...group, created_at: 5, last_activity_at: 5 }),
    ]);
    await addAccount('ana');
    const seat = {
      group_id: 'new',
      id: 's1',
      name: 'Ana',
      account_id: 'ana',
      household: 'Home',
      status: 'merged',
      merged_into: 's2',
      rev: 2,
      last_seq: 3,
      created_seq: 6,
      created_op_id: 'op-6',
      claimed_at: 4,
      created_at: 5,
    };
    await run('insertSeats', [seat]);
    expect(await read('writeSeats', ['new'])).toEqual([seat]);
  });

  it('stores an op as it was given', async () => {
    const full = {
      bundle_id: 'b',
      prev_seq: 3,
      undoes_seq: 4,
      device_id: 'alias',
      patch: '{"d":"x"}',
      delta: '{"USD":{}}',
      client_at: 7,
      rev: 2,
    };
    await run('insertOps', [op('g', 5, full), op('h', 5)]);
    const { g, ...columns } = op('g', 5, full) as { g: string };
    const ops = (await sql<OpRow>('SELECT * FROM ops ORDER BY group_id')).results;
    expect(ops[0]).toEqual({ ...columns, group_id: g, redacted_at: null });
    expect(ops[1]).toMatchObject({ group_id: 'h', patch: null, delta: null, client_at: null });
    const state = await sql('SELECT typeof(state) AS s, typeof(seq) AS n FROM ops LIMIT 1');
    expect(state.results).toEqual([{ s: 'text', n: 'integer' }]);
  });

  it('rewrites the named op and no other', async () => {
    await addOps('g', 1, 3);
    await addOps('h', 2, 2);
    const before = await sql<OpRow>('SELECT * FROM ops ORDER BY group_id, seq');
    await run('rewriteOps', [{ g: 'g', s: 2, state: '{"d":"(erased)"}', patch: null }], NOW + 5);
    const after = await sql<OpRow>('SELECT * FROM ops ORDER BY group_id, seq');
    expect(after.results).toEqual(
      before.results.map((row) =>
        row.group_id === 'g' && row.seq === 2
          ? { ...row, state: '{"d":"(erased)"}', patch: null, redacted_at: NOW + 5 }
          : row,
      ),
    );
  });

  it('inserts and updates entity heads, and refuses a second one with the same id', async () => {
    await run('insertEntities', [entity('e1'), entity('e2')]);
    await expect(run('insertEntities', [entity('e2')])).rejects.toThrow(/UNIQUE/);
    const change = { rev: 2, last_seq: 4, last_op_id: 'g-op-4', deleted: 1, effect: null };
    const rest = { file_ids: null, parent_id: null, updated_at: NOW + 1 };
    await run('updateEntities', [
      entity('e1', { ...change, ...rest, kind: 'comment', created_seq: 9 }),
    ]);
    const rows = (await sql('SELECT * FROM entities ORDER BY id')).results;
    expect(rows).toEqual([entity('e1', { ...change, ...rest }), entity('e2')]);
  });

  it('changes the name and household of a seat, never its account, status or merge', async () => {
    await addAccount('ana');
    await addSeat('g', 's1', { account_id: 'ana', claimed_at: 5 });
    await addSeat('h', 's1');
    const wanted = { name: 'Ana', household: 'Home', rev: 2, last_seq: 4 };
    const other = { account_id: null, status: 'removed', merged_into: 's2' };
    await run('updateSeats', [{ group_id: 'g', id: 's1', ...wanted, ...other }]);
    const rows = await read('writeSeats', ['g', 'h']);
    expect(rows).toEqual([
      expect.objectContaining({
        ...wanted,
        account_id: 'ana',
        status: 'active',
        merged_into: null,
      }),
      expect.objectContaining({ group_id: 'h', name: 'Name of s1', household: null, rev: 1 }),
    ]);
  });

  it('updates every column a write may change of a group, and no other', async () => {
    const after = {
      head_seq: 7,
      name: 'New name',
      rev: 3,
      last_seq: 6,
      balances: '{"USD":{"s1":5}}',
      link_secret: null,
      link_epoch: 2,
      join_epoch: 14,
      deleted_at: 8,
      purge_after: 9,
      last_activity_at: 10,
      quota_day: '2026-10-15',
      quota_base_seq: 1,
      quota_bytes: 11,
      quota_guest_resets: 12,
      quota_account_resets: 13,
      quota_guest_deletes: 15,
      quota_account_deletes: 16,
    };
    const all = async (): Promise<unknown[]> =>
      (await sql('SELECT * FROM groups ORDER BY id')).results;
    const [g, h] = (await all()) as object[];
    await run('updateGroups', [{ g: 'g', ...after, epoch: 99, kind: 'x', created_by: 'x' }]);
    expect(await all()).toEqual([{ ...g, ...after }, h]);
  });

  it('numbers the events of each account after its last one, and skips an account that is gone', async () => {
    await addAccount('ana');
    await addAccount('bo');
    await sql("UPDATE accounts SET event_seq = 9 WHERE id = 'bo'");
    const event = { kind: 'signin', device_id: 'd', payload: '{"x":1}', created_at: NOW };
    const list = [
      { a: 'ana', k: 1, ...event },
      { a: 'ana', k: 2, ...event },
      { a: 'bo', k: 1, ...event },
      { a: 'gone', k: 1, ...event },
    ];
    await run('insertEvents', list);
    await run('bumpEventSeq', list);
    expect(
      (await sql('SELECT account_id, seq FROM account_events ORDER BY account_id, seq')).results,
    ).toEqual([
      { account_id: 'ana', seq: 1 },
      { account_id: 'ana', seq: 2 },
      { account_id: 'bo', seq: 10 },
    ]);
    const stored = await sql("SELECT * FROM account_events WHERE account_id = 'bo'");
    expect(stored.results).toEqual([{ account_id: 'bo', seq: 10, ...event }]);
    expect((await sql('SELECT id, event_seq FROM accounts ORDER BY id')).results).toEqual([
      { id: 'ana', event_seq: 2 },
      { id: 'bo', event_seq: 10 },
    ]);
    expect(await read('accountEvents', 'ana', 1, 10)).toEqual([
      { seq: 2, kind: 'signin', payload: '{"x":1}', created_at: NOW },
    ]);
  });

  it('reads the entities a write names with the op they show and the op that made them', async () => {
    await run('insertOps', [
      op('g', 1, { entity_id: 'e' }),
      op('g', 2, { entity_id: 'e', kind: 'expense.delete', rev: 2, prev_seq: 1 }),
    ]);
    await run('insertEntities', [entity('e', { rev: 2, last_seq: 2, last_op_id: 'g-op-2' })]);
    const names = [
      { g: 'g', e: 'e' },
      { g: 'h', e: 'e' },
    ];
    const rows = await read<WriteEntityRow>('writeEntities', names);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      group_id: 'g',
      id: 'e',
      op_kind: 'expense.delete',
      state: '{"n":2}',
      prev_seq: 1,
      schema_v: 1,
      created_op_id: 'g-op-1',
    });
    // With the head's own columns the row holds the whole op.
    const [whole] = await read<OpRow>('opsAt', [{ g: 'g', s: 2 }]);
    const { op_kind, rev, last_seq, last_op_id, ...row } = rows[0] as WriteEntityRow;
    expect({ ...row, kind: op_kind, rev, seq: last_seq, op_id: last_op_id }).toMatchObject(
      Object.fromEntries(
        Object.entries(whole as OpRow).filter(
          ([key]) => !['entity_id', 'entity_kind'].includes(key),
        ),
      ),
    );
  });

  it('reads whole ops at exact seqs, and the group op a write needs', async () => {
    await addOps('g', 1, 3);
    await run('insertOps', [op('h', 1, { entity_kind: 'group', entity_id: 'h' })]);
    const at = [
      { g: 'g', s: 3 },
      { g: 'h', s: 1 },
      { g: 'g', s: 9 },
    ];
    const keys = (rows: OpRow[]): unknown => rows.map((row) => [row.group_id, row.seq]);
    expect(keys(await read<OpRow>('opsAt', at))).toEqual([
      ['g', 3],
      ['h', 1],
    ]);
    expect(keys(await read<OpRow>('writeGroups', at))).toEqual([['h', 1]]);
  });

  it('pages entities by id and ops from the newest', async () => {
    await addOps('g', 1, 9);
    const ids = ['e1', 'e2', 'e3'];
    await run(
      'insertOps',
      [10, 11, 12].map((seq) => op('g', seq, { entity_id: ids[12 - seq] })),
    );
    await run(
      'insertEntities',
      ids.map((id, i) => entity(id, { last_seq: 12 - i, deleted: i === 1 ? 1 : 0 })),
    );
    const seqs = (rows: OpRow[]): number[] => rows.map((row) => row.seq);
    expect(seqs(await read<OpRow>('bootstrapPage', 'g', '', 2, 1_000))).toEqual([12, 11]);
    expect(seqs(await read<OpRow>('bootstrapPage', 'g', 'e2', 2, 1_000))).toEqual([10]);
    expect(seqs(await read<OpRow>('recentOps', 'g', 3, 7, 1_000))).toEqual([12, 11, 10, 7]);
    expect(seqs(await read<OpRow>('recentOps', 'g', 3, 11, 1_000))).toEqual([12, 11, 10, 11]);
    expect(seqs(await read<OpRow>('historyPage', 'g', 10, 3, 1_000))).toEqual([9, 8, 7]);
  });
});

describe('sinceBase', () => {
  it('walks each chain from its head down to the revision after the base', async () => {
    await addGroups('chain');
    // Revision n of the entity is at seq 2n, between ops of others.
    await run(
      'insertOps',
      Array.from({ length: 500 }, (_, i) => i + 1).flatMap((n) => [
        op('chain', 2 * n - 1),
        op('chain', 2 * n, { entity_id: 'e', rev: n, prev_seq: n === 1 ? null : 2 * n - 2 }),
      ]),
    );
    const revs = async (s: number, b: number, bytes = 1_000_000): Promise<number[]> =>
      (await read<OpRow>('sinceBase', [{ g: 'chain', s, b }], bytes))
        .map((row) => row.rev)
        .sort((x, y) => x - y);
    expect(await revs(24, 9)).toEqual([10, 11, 12]);
    expect(await revs(6, 0)).toEqual([1, 2, 3]);
    // Cut by its bytes it keeps what is next to the base, and its head.
    const [row] = await read<OpRow>('opsAt', [{ g: 'chain', s: 2 }]);
    const size = [row?.state, row?.patch, row?.delta].join('').length;
    expect(await revs(24, 0, 2 * size)).toEqual([1, 2, 3, 12]);
    expect(await revs(6, 3)).toEqual([]);
    const capped = await revs(1_000, 0);
    expect(capped).toHaveLength(400);
    expect(capped[0]).toBe(101);
    const two = [
      { g: 'chain', s: 24, b: 10 },
      { g: 'chain', s: 6, b: 1 },
    ];
    const rows = await read<OpRow>('sinceBase', two, 1_000_000);
    expect(rows.map((row) => row.rev).sort((a, b) => a - b)).toEqual([2, 3, 11, 12]);
  });

  it('lets the entities take turns, so that a long chain does not crowd out a short one', async () => {
    await addGroups('long', 'short');
    for (const [g, length] of [
      ['long', 500],
      ['short', 50],
    ] as const)
      await run(
        'insertOps',
        Array.from({ length }, (_, i) =>
          op(g, i + 1, { entity_id: 'e', rev: i + 1, prev_seq: i === 0 ? null : i }),
        ),
      );
    const rows = await read<OpRow>(
      'sinceBase',
      [
        { g: 'long', s: 500, b: 0 },
        { g: 'short', s: 50, b: 0 },
      ],
      1_000_000,
    );
    const revs = (g: string): number[] =>
      rows
        .filter((row) => row.group_id === g)
        .map((row) => row.rev)
        .sort((x, y) => x - y);
    expect([revs('long').length, revs('short').length]).toEqual([350, 50]);
    // A chain is whole when its oldest row is the revision after the base; a cut one is not.
    expect([revs('long')[0], revs('short')[0]]).toEqual([151, 1]);
  });
});

describe('the guards of a write', () => {
  beforeEach(async () => {
    await sql('DELETE FROM batch_guard');
  });

  it('pass in silence while everything is as planned, and refuse otherwise', async () => {
    await addGroups('ok', 'deleted', 'purged');
    await sql('UPDATE groups SET head_seq = 10');
    await sql("UPDATE groups SET deleted_at = 5 WHERE id = 'deleted'");
    await sql("UPDATE groups SET deleted_at = 5, purging_at = 6 WHERE id = 'purged'");
    await addSeat('ok', 's1', { rev: 10 });
    await run('insertEntities', [entity('e1', { group_id: 'ok', rev: 10 })]);
    const good = { g: 'ok', h: 10, del: 0 };
    await run('guardHeads', [good, { g: 'deleted', h: 10, del: 1 }]);
    await run('guardRevs', [{ g: 'ok', e: 'e1', r: 10 }]);
    await run('guardSeatRevs', [{ g: 'ok', e: 's1', r: 10 }]);
    await run('guardOnce', 'no_such_key');
    for (const bad of [
      { g: 'ok', h: 9, del: 0 },
      { g: 'deleted', h: 10, del: 0 },
      { g: 'purged', h: 10, del: 1 },
      { g: 'nowhere', h: 10, del: 0 },
      { g: 'ok', h: 11, del: 0 },
      // A caller's mistake must stop the batch: a missing field, a NaN (null in JSON) or text.
      { g: 'ok', del: 0 },
      { g: 'ok', h: null, del: 0 },
      { g: 'ok', h: Number.NaN, del: 0 },
      { g: 'ok', h: 'x', del: 0 },
      { h: 10, del: 0 },
      { g: 'deleted', h: 10 },
      { g: 'deleted', h: 10, del: null },
      { g: 'deleted', h: 10, del: '0' },
      { g: 'deleted', h: 10, del: '1' },
    ])
      await expect(run('guardHeads', [good, bad]), JSON.stringify(bad)).rejects.toThrow(/CHECK/);
    for (const name of ['guardRevs', 'guardSeatRevs'] as const) {
      const e = name === 'guardRevs' ? 'e1' : 's1';
      await expect(run(name, [{ g: 'ok', e, r: 9 }])).rejects.toThrow(/CHECK/);
      await expect(run(name, [{ g: 'ok', e: 'x', r: 1 }])).rejects.toThrow(/CHECK/);
    }
    await expect(run('guardOnce', 'schema_version')).rejects.toThrow(/CHECK/);
    expect((await sql('SELECT * FROM batch_guard')).results).toEqual([]);
  });
});

describe('accountSet', () => {
  it("gives the account's own rows by part, and no secret", async () => {
    await addAccount('ana2');
    await addAccount('bo2');
    await sql(
      "INSERT INTO contacts (account_id, id, name, created_at, updated_at) VALUES ('ana2', 'c', 'Bo', 1, 2), ('bo2', 'c', 'Ana', 1, 2)",
    );
    await sql(
      "INSERT INTO contact_seats (account_id, group_id, seat_id, contact_id, created_at) VALUES ('ana2', 'g', 's', 'c', 1)",
    );
    await sql("INSERT INTO blocks (account_id, blocked_id, created_at) VALUES ('ana2', 'x', 1)");
    await sql(
      "INSERT INTO invites (id, secret_hash, created_by, created_at, expires_at) VALUES ('i', x'01', 'ana2', 1, 2)",
    );
    const rows = await read<{ t: string; j: string }>('accountSet', 'ana2');
    expect(rows.map(({ t, j }) => [t, JSON.parse(j) as unknown])).toEqual([
      [
        'profile',
        {
          id: 'ana2',
          name: 'Name of ana2',
          email: null,
          role: 'member',
          currency: 'USD',
          locale: 'en',
          time_zone: null,
        },
      ],
      ['contact', { id: 'c', name: 'Bo', linked_account_id: null, created_at: 1, updated_at: 2 }],
      ['contact_seat', { group_id: 'g', seat_id: 's', contact_id: 'c', created_at: 1 }],
      ['block', { blocked_id: 'x', created_at: 1 }],
      [
        'invite',
        {
          id: 'i',
          group_id: null,
          seat_id: null,
          created_at: 1,
          expires_at: 2,
          used_at: null,
          revoked_at: null,
        },
      ],
    ]);
  });
});
