import type { BootstrapReply, OpRecord, SyncReply } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { findOwnOp } from '../../../src/lib/sync/settle';
import { addBill, bill, G, G2, seat, uuid } from './helpers/make';
import {
  addShared,
  copyOf,
  edited,
  hasOps,
  type Phone,
  truthOf,
  type,
  world,
} from './helpers/phone';
import { problem, type LedgerServer } from './helpers/server';

/** A word that must not be anywhere once it was redacted. */
const SENTINEL = 'Quillfeather';
const BILL = uuid('thing', 9);

/** A bill of Ana and Bruno. */
const shared = (id: string, tot = 1_000, d?: string) => bill(id, [seat(1), seat(2)], tot, d);

/** Changes the next answers to a sync. */
function change(phone: Phone, edit: (body: SyncReply) => void): void {
  phone.after = (r, reply) => (r.path === '/api/sync' ? edited(reply, edit) : reply);
}

/** A synced phone. */
async function synced(): Promise<{ server: LedgerServer; phone: Phone }> {
  const made = world();
  await made.phone.client.sync();
  return made;
}

describe('ops as they come', () => {
  it('count once, also when they come twice', async () => {
    const { server, phone } = await synced();
    server.putBill(G, BILL, shared(BILL));
    server.addName(G, seat(7), 'Chandra');
    await phone.client.sync();
    const before = phone.memory.dump();
    // The whole log again, from a phone that forgot how far it was.
    const group = await phone.memory.group(G);
    await phone.memory.commit({ groups: [{ ...(group as NonNullable<typeof group>), cursor: 2 }] });
    await phone.client.sync();
    expect(JSON.parse(phone.memory.dump())).toEqual(JSON.parse(before));
  });

  it.each([
    ['a gap', (ops: OpRecord[]) => ops.splice(1, 1)],
    ['a late start', (ops: OpRecord[]) => ops.splice(0, 1)],
    ['an op twice', (ops: OpRecord[]) => ops.splice(1, 0, ops[0] as OpRecord)],
    ['two ops the wrong way round', (ops: OpRecord[]) => ops.reverse()],
    [
      'an op of another group between them',
      (ops: OpRecord[]) => Object.assign(ops[1] as OpRecord, { group_id: G2 }),
    ],
  ])('with %s are not stored, and the group loads again', async (_name, damage) => {
    const { server, phone } = await synced();
    for (let n = 1; n <= 3; n += 1) server.addName(G, seat(10 + n), 'Chandra');
    change(phone, ({ ops }) => damage(ops));
    phone.commitsLeft = 1;
    await expect(phone.client.sync()).rejects.toThrow();
    expect(await phone.memory.group(G)).toMatchObject({ cursor: 3, loading: '' });
    expect(await phone.memory.seats(G)).toHaveLength(2);
    phone.start();
    phone.after = (_r, reply) => reply;
    await phone.client.sync();
    expect(phone.reads).toContain(`/api/groups/${G}/bootstrap`);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('of one damaged group do not hold up another', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    await phone.client.sync();
    server.addName(G, seat(7), 'Chandra');
    server.addName(G2, seat(7), 'Chandra');
    change(phone, ({ ops }) => {
      const first = ops.find(({ group_id }) => group_id === G) as OpRecord;
      first.seq += 5;
    });
    phone.commitsLeft = 1;
    await expect(phone.client.sync()).rejects.toThrow();
    expect(await copyOf(phone, G2)).toEqual(truthOf(server, G2));
    expect(await phone.memory.group(G)).toMatchObject({ cursor: 3, loading: '' });
  });

  it('go on from the cursor, not from the highest op that was seen', async () => {
    const { server, phone } = await synced();
    for (let n = 1; n <= 4; n += 1) server.addName(G, seat(10 + n), 'Chandra');
    await phone.client.sync();
    expect((await phone.memory.group(G))?.cursor).toBe(7);
    // A page of a load may hold a later op than the cursor.
    server.addName(G, seat(21), 'Chandra');
    server.addName(G, seat(22), 'Chandra');
    const late = server.putBill(G, BILL, shared(BILL));
    expect(late.seq).toBe(10);
    await phone.memory.commit({
      entities: [
        {
          g: G,
          id: BILL,
          kind: 'expense',
          rev: 1,
          lastSeq: 10,
          state: late.state,
          deleted: false,
          effect: late.delta,
        },
      ],
    });
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs[0]?.cursors).toEqual({ [G]: 7 });
    expect(phone.reads).toEqual([]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('keep a text that is longer than the phone would allow', async () => {
    const { server, phone } = await synced();
    const long = '\u{1780}\u{17D2}\u{1798}'.repeat(400);
    server.putBill(G, BILL, shared(BILL, 1_000, long));
    await phone.client.sync();
    expect(await phone.memory.entity(G, BILL)).toMatchObject({ state: { d: long } });
  });

  it('delete a bill, and take its money back', async () => {
    const { server, phone } = await synced();
    server.putBill(G, BILL, shared(BILL));
    await phone.client.sync();
    server.remove(G, BILL);
    await phone.client.sync();
    expect(await phone.memory.entity(G, BILL)).toMatchObject({ deleted: true, rev: 2 });
    expect(phone.reads).toHaveLength(1);
  });
});

describe('a redaction', () => {
  it('leaves the text nowhere, not in the patch of a rename either', async () => {
    const { server, phone } = await synced();
    server.rename(G, seat(2), SENTINEL);
    server.putBill(G, BILL, shared(BILL, 900, `Lunch with ${SENTINEL}`));
    await phone.client.sync();
    expect(phone.memory.dump()).toContain(SENTINEL);
    server.redact(G, seat(2), { name: 'Former member' });
    server.redact(G, BILL, { d: '' });
    await phone.client.sync();
    expect(phone.memory.dump()).not.toContain(SENTINEL);
    expect((await phone.memory.opsOf(G, seat(2))).map(({ patch }) => patch)).toEqual([
      null,
      { name: 'Former member' },
    ]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('cleans a name that a page of names brings from before it', async () => {
    const { server, phone } = await synced();
    server.rename(G, seat(2), SENTINEL);
    server.redact(G, seat(2), { name: 'Former member' });
    await phone.client.sync();
    const group = await phone.memory.group(G);
    await phone.memory.commit({
      groups: [{ ...(group as NonNullable<typeof group>), loading: '' }],
    });
    phone.after = (_r, reply) => {
      if (reply.kind !== 'ok') return reply;
      const body = JSON.parse(JSON.stringify(reply.body)) as Partial<BootstrapReply>;
      for (const name of body.first?.seats ?? []) if (name.id === seat(2)) name.name = SENTINEL;
      return { kind: 'ok', body };
    };
    await phone.client.sync();
    expect(phone.memory.dump()).not.toContain(SENTINEL);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('cleans a bill whose ops the phone does not hold', async () => {
    const { server, phone } = world();
    server.limits.recent = 1;
    server.putBill(G, BILL, shared(BILL, 900, SENTINEL));
    server.rename(G, seat(2), 'Bo');
    await phone.client.sync();
    expect(await phone.memory.opsOf(G, BILL)).toEqual([]);
    expect(phone.memory.dump()).toContain(SENTINEL);
    server.redact(G, BILL, { d: '' });
    await phone.client.sync();
    expect(phone.memory.dump()).not.toContain(SENTINEL);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('is not undone by the answer to a bill that landed long ago', async () => {
    const { server, phone } = await synced();
    await type(phone, addBill(1, [seat(1), seat(2)], { d: SENTINEL }));
    phone.after = (r, reply) => (hasOps(r) ? { kind: 'offline' } : reply);
    phone.before = (r) => (hasOps(r) ? null : { kind: 'offline' });
    await phone.client.sync();
    expect(server.landed.size).toBe(1);
    server.redact(G, uuid('thing', 1), { d: '' });
    // The group is to be loaded, and may not be before tomorrow.
    const group = await phone.memory.group(G);
    await phone.memory.commit({
      groups: [{ ...(group as NonNullable<typeof group>), loading: '' }],
    });
    phone.after = (_r, reply) => reply;
    phone.before = (r) =>
      r.path === '/api/sync' ? null : problem(429, 'daily_cap', { retryAfter: 40_000 });
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    expect(phone.memory.dump()).not.toContain(SENTINEL);
  });

  /** Puts the text back into every row of the bill in an answer, as a late copy would have it. */
  function late(rows: readonly OpRecord[]): void {
    for (const row of rows)
      if (row.entity_id === BILL && row.entity_kind === 'expense') row.state['d'] = SENTINEL;
  }

  it.each(['pull', 'bootstrap page', 'recent', 'history'])(
    'cleans a copy from before it that a %s brings after it, also after a restart',
    async (way) => {
      const { server, phone } = await synced();
      server.putBill(G, BILL, shared(BILL, 900, SENTINEL));
      await phone.client.sync();
      server.redact(G, BILL, { d: '' });
      await phone.client.sync();
      const group = await phone.memory.group(G);
      expect(group?.redactions).toHaveLength(1);
      phone.after = (_r, reply) => {
        if (reply.kind !== 'ok') return reply;
        const body = JSON.parse(JSON.stringify(reply.body)) as {
          ops: OpRecord[];
          first?: { recent: OpRecord[] } | null;
        };
        if (way === 'recent') late(body.first?.recent ?? []);
        else late(body.ops);
        return { kind: 'ok', body };
      };
      for (const restart of [false, true]) {
        if (restart) phone.start();
        const over = way === 'pull' ? { cursor: 3 } : way === 'history' ? {} : { loading: '' };
        await phone.memory.commit({
          groups: [{ ...(group as NonNullable<typeof group>), ...over }],
          ...(way === 'history' ? { dropOps: [{ g: G, below: 5 }] } : {}),
        });
        phone.requests.length = 0;
        if (way === 'history') expect(await phone.client.history(G)).toEqual({ more: false });
        else await phone.client.sync();
        expect(phone.requests.length).toBeGreaterThan(0);
        expect(phone.memory.dump()).not.toContain(SENTINEL);
        expect(await phone.memory.opsOf(G, BILL)).toHaveLength(1);
      }
    },
  );
});

describe('the account', () => {
  it('is replaced when its revision moves, and left alone when nothing did', async () => {
    const { server, phone } = await synced();
    server.accountRev = 2;
    await phone.client.sync();
    expect((await phone.memory.meta()).accountRev).toBe(2);
    const { set } = await phone.memory.meta();
    await phone.client.sync();
    expect((await phone.memory.meta()).set).toEqual(set);
    expect(set).not.toBeNull();
  });
});

describe('whose op a conflict shows', () => {
  const op = (n: number, over: Partial<OpRecord> = {}): OpRecord =>
    ({ op_id: uuid('op', n), seq: n, undoes_seq: null, ...over }) as OpRecord;
  const conflict = (head: OpRecord | null, since: OpRecord[]) => ({
    id: uuid('op', 1),
    status: 409 as const,
    code: 'conflict' as const,
    head,
    since,
  });

  it('is its own when it is in the list, and then it landed', () => {
    expect(findOwnOp(conflict(op(3), [op(1), op(3)]), uuid('op', 1))).toBe('applied');
    expect(findOwnOp(conflict(op(1), []), uuid('op', 1))).toBe('applied');
  });

  it('is its own, taken back by a later undo', () => {
    const undo = op(3, { undoes_seq: 1 });
    expect(findOwnOp(conflict(undo, [op(1), undo]), uuid('op', 1))).toBe('superseded');
  });

  it('is somebody else', () => {
    expect(findOwnOp(conflict(op(3), [op(2), op(3)]), uuid('op', 1))).toBe('conflict');
    expect(findOwnOp(conflict(null, []), uuid('op', 1))).toBe('conflict');
  });
});
