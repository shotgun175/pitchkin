import type { HistoryReply, OpRecord } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { bill, G, G2, seat, uuid } from './helpers/make';
import { answers, type Phone, world } from './helpers/phone';
import { problem, type LedgerServer } from './helpers/server';

/** A phone with the newest 5 ops of a group of 20, and pages of 6. */
async function synced(): Promise<{ server: LedgerServer; phone: Phone }> {
  const { server, phone } = world();
  for (let n = 4; n <= 20; n += 1) server.addName(G, seat(n), 'Chandra');
  server.limits.recent = 5;
  server.limits.history = 6;
  await phone.client.sync();
  phone.requests.length = 0;
  return { server, phone };
}

const seqs = async (phone: Phone): Promise<number[]> =>
  (await phone.memory.ops(G, { limit: 100 })).map(({ seq }) => seq);
const down = (from: number, to: number): number[] =>
  Array.from({ length: from - to + 1 }, (_, i) => from - i);

describe('older history', () => {
  it('goes on below what the phone has, down to the first op', async () => {
    const { phone } = await synced();
    expect(await seqs(phone)).toEqual(down(20, 16));
    expect(await phone.client.history(G)).toEqual({ more: true });
    expect(await seqs(phone)).toEqual(down(20, 10));
    expect(await phone.client.history(G)).toEqual({ more: true });
    expect(await phone.client.history(G)).toEqual({ more: false });
    expect(await seqs(phone)).toEqual(down(20, 1));
    expect(await phone.client.history(G)).toEqual({ more: false });
    expect(phone.reads.map((path) => path.split('?')[1])).toEqual([
      'before=16',
      'before=10',
      'before=4',
    ]);
  });

  it('fills a hole before it goes further back', async () => {
    const { phone } = await synced();
    const [oldest] = (await phone.memory.ops(G, { limit: 100 })).slice(-1);
    await phone.memory.commit({ ops: [{ ...(oldest as NonNullable<typeof oldest>), seq: 3 }] });
    await phone.client.history(G);
    expect(phone.reads[0]).toContain('before=16');
  });

  it('stores only what joins on', async () => {
    const { phone } = await synced();
    phone.after = (_r, reply) => {
      if (reply.kind !== 'ok') return reply;
      const body = JSON.parse(JSON.stringify(reply.body)) as HistoryReply;
      body.ops.splice(2, 1);
      return { kind: 'ok', body };
    };
    expect(await phone.client.history(G)).toEqual({ more: true });
    expect(await seqs(phone)).toEqual(down(20, 14));
  });

  it('ends at the first op, whatever the server says of more', async () => {
    const { phone } = await synced();
    phone.after = (_r, reply) =>
      reply.kind === 'ok'
        ? { kind: 'ok', body: { ...(reply.body as HistoryReply), more: true } }
        : reply;
    const answers = [1, 2, 3].map(() => phone.client.history(G));
    expect(await Promise.all(answers)).toEqual([{ more: true }, { more: true }, { more: false }]);
  });

  it.each([
    [{ kind: 'offline' } as const, 'offline'],
    [problem(429, 'daily_cap', { retryAfter: 60 }), 'daily_cap'],
    [{ kind: 'blocked', status: 503 } as const, 'blocked'],
  ])('says why it cannot', async (reply, code) => {
    const { phone } = await synced();
    phone.before = answers(reply);
    expect(await phone.client.history(G)).toEqual({ problem: code });
    expect(await seqs(phone)).toEqual(down(20, 16));
  });

  it('knows no group it does not have', async () => {
    const { phone } = await synced();
    expect(await phone.client.history(G2)).toEqual({ problem: 'not_found' });
    expect(phone.requests).toEqual([]);
  });

  it('stores nothing of a page with an op of another group', async () => {
    const { phone } = await synced();
    phone.after = (_r, reply) => {
      if (reply.kind !== 'ok') return reply;
      const body = JSON.parse(JSON.stringify(reply.body)) as HistoryReply;
      Object.assign(body.ops[3] as object, { group_id: G2 });
      return { kind: 'ok', body };
    };
    expect(await phone.client.history(G)).toEqual({ problem: 'invalid' });
    expect(await seqs(phone)).toEqual(down(20, 16));
  });

  it('stores nothing it cannot read', async () => {
    const { phone } = await synced();
    phone.after = (_r, reply) => {
      if (reply.kind !== 'ok') return reply;
      const body = JSON.parse(JSON.stringify(reply.body)) as HistoryReply;
      Object.assign(body.ops[0] as object, { kind: 'poll.add' });
      return { kind: 'ok', body };
    };
    expect(await phone.client.history(G)).toEqual({ problem: 'refresh' });
    expect(await seqs(phone)).toEqual(down(20, 16));
    expect((await phone.memory.meta()).refresh?.version).toBe('1.0.0');
  });
});

describe('a redaction in an older page', () => {
  const SENTINEL = 'Quillfeather';
  const BILL = uuid('thing', 9);

  /** A phone with the ops 16 to 20 of a group: op 4 made a bill whose text op 12 took out. */
  async function redacted(): Promise<{ phone: Phone; dirty: OpRecord }> {
    const { server, phone } = world();
    const dirty = server.putBill(G, BILL, bill(BILL, [seat(1), seat(2)], 900, SENTINEL));
    expect(dirty.seq).toBe(4);
    for (let n = 5; n <= 11; n += 1) server.addName(G, seat(n), 'Chandra');
    server.redact(G, BILL, { d: '' });
    for (let n = 13; n <= 20; n += 1) server.addName(G, seat(n), 'Chandra');
    server.limits.recent = 5;
    server.limits.history = 6;
    await phone.client.sync();
    return { phone, dirty };
  }

  it('is remembered for the pages before it, also after a restart', async () => {
    const { phone, dirty } = await redacted();
    expect(await phone.client.history(G)).toEqual({ more: true });
    phone.start();
    phone.after = (_r, reply) => {
      if (reply.kind !== 'ok') return reply;
      const body = JSON.parse(JSON.stringify(reply.body)) as HistoryReply;
      body.ops = body.ops.map((op) => (op.seq === dirty.seq ? dirty : op));
      return { kind: 'ok', body };
    };
    await phone.client.history(G);
    expect(await phone.memory.opsOf(G, BILL)).toHaveLength(1);
    expect(phone.memory.dump()).not.toContain(SENTINEL);
  });

  it('cleans what is cached from before it', async () => {
    const { phone, dirty } = await redacted();
    await phone.memory.commit({ ops: [dirty] });
    await phone.client.history(G);
    expect(await phone.memory.opsOf(G, BILL)).toHaveLength(1);
    expect(phone.memory.dump()).not.toContain(SENTINEL);
  });
});
