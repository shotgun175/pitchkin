import type { PhoneOp } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../../../src/lib/sync/memory-store';
import type { Reply } from '../../../src/lib/sync/ports';
import { addBill, addSeat, bill, createGroup, G, G2, queued, seat, uuid } from './helpers/make';
import {
  ANA,
  answers,
  BRUNO,
  copyOf,
  edited,
  GUEST,
  hasOps,
  Phone,
  truthOf,
  type,
  world,
} from './helpers/phone';
import { problem, type LedgerServer } from './helpers/server';

const EMPTY = new MemoryStore().dump();

/** Everything a phone keeps but its settings. */
const without = (dump: string): unknown => ({ ...(JSON.parse(dump) as object), meta: null });

describe('another person on the phone', () => {
  it('sees nothing of the last one, and sends nothing for them', async () => {
    const { server, phone } = world();
    server.addGroup(G2, { [seat(1)]: 'Ana' }, { [`a:${ANA.account}`]: seat(1) });
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2, [seat(1)], { g: G2 }));
    phone.session = BRUNO;
    const outcome = await phone.client.sync();
    expect(outcome).toMatchObject({ status: 'done', discarded: 2 });
    expect(await phone.memory.outbox()).toEqual([]);
    expect((await phone.memory.groups()).map(({ id }) => id)).toEqual([G]);
    const dump = phone.memory.dump();
    expect(dump).not.toContain(G2);
    const { events } = JSON.parse(dump) as { events: Record<string, { payload: { l: string } }> };
    expect(Object.values(events).map(({ payload }) => payload.l)).toEqual([BRUNO.account]);
    const meta = await phone.memory.meta();
    expect(meta.identity).toEqual(BRUNO);
    expect(meta.set?.profile.id).toBe(BRUNO.account);
    expect(server.head(G, uuid('thing', 1))).toBeUndefined();
    expect(server.head(G2, uuid('thing', 2))).toBeUndefined();
    // The request after the change of hands asked for everything, as a new phone does.
    const at = phone.syncs.findIndex(({ tag }, i) => i > 0 && tag === null);
    expect(phone.syncs[at]).toMatchObject({
      cursors: {},
      account_seq: null,
      account_rev: null,
      ops: [],
    });
  });

  it('finds what they left themselves, whoever the phone thought was here', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    const by = { tag: BRUNO.tag, account: BRUNO.account, seat: seat(2) };
    await phone.memory.commit({ outboxPut: [queued(addBill(1), 1, { by })] });
    phone.session = BRUNO;
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
  });

  it('with another account under the same tag starts from nothing too', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    phone.session = { tag: ANA.tag, account: BRUNO.account };
    await phone.client.sync();
    expect((await phone.memory.meta()).set?.profile.id).toBe(BRUNO.account);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    expect((await phone.memory.group(G))?.member.seat).toBe(seat(2));
  });

  it('is noticed before anything else in the answer', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    server.config = { ...server.config, min_version: '9.0.0' };
    phone.session = BRUNO;
    let first = true;
    phone.after = (r, reply) => {
      if (r.path !== '/api/sync') return reply;
      const mine = first;
      first = false;
      return edited(reply, (body) => {
        if (!mine) body.config.min_version = '0.0.0';
      });
    };
    expect((await phone.client.sync()).status).toBe('done');
    expect((await phone.memory.meta()).identity).toEqual(BRUNO);
  });

  it('does not get a change that was made for the last one', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    phone.session = BRUNO;
    const [, answer] = await Promise.all([phone.client.sync(), phone.client.sendNow(addBill(1))]);
    expect(answer).toEqual({ problem: 'identity' });
    expect(server.head(G, uuid('thing', 1))).toBeUndefined();
  });

  it('does not get it as another guest either', async () => {
    const { server } = world();
    const next = { tag: BRUNO.tag, account: null };
    server.enter(G, `d:${GUEST.tag}`, seat(1));
    server.enter(G, `d:${next.tag}`, seat(2));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    phone.session = next;
    const [, answer] = await Promise.all([phone.client.sync(), phone.client.sendNow(addBill(1))]);
    expect(answer).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });

  it('is found out by the change itself, which is not made', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    phone.session = BRUNO;
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'identity' });
    expect(server.head(G, uuid('thing', 1))).toBeUndefined();
  });

  it('who comes back finds what they typed, when nobody was there between', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.session = null;
    expect((await phone.client.sync()).status).toBe('signed_out');
    expect(await phone.memory.outbox()).toHaveLength(1);
    // A new session of the same account has a new tag.
    phone.session = { tag: BRUNO.tag, account: ANA.account };
    phone.signIns += 1;
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    expect(server.head(G, uuid('thing', 1))).toBeDefined();
  });

  it('a guest who signs in keeps all of it', async () => {
    const { server } = world();
    server.enter(G, `d:${GUEST.tag}`, seat(1));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.session = ANA;
    phone.signIns += 1;
    phone.requests.length = 0;
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
    expect((await phone.memory.meta()).set?.profile.id).toBe(ANA.account);
  });
});

describe('a guest whose phone somebody else signs in on', () => {
  const mom = seat(3);

  /** A group with a third name, Mom, and the phone she uses as a guest. */
  async function momsPhone(): Promise<{ server: LedgerServer; phone: Phone }> {
    const { server } = world();
    server.addName(G, mom, 'Mom');
    server.enter(G, `d:${GUEST.tag}`, mom);
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    phone.requests.length = 0;
    return { server, phone };
  }

  /** The ops the phone sent, by what they were sent as. */
  const sentBy = (phone: Phone): [string, string | null][] =>
    phone.syncs.flatMap(({ account, ops }) =>
      ops.map(({ id }): [string, string | null] => [id, account]),
    );

  it.each([true, false])(
    'has her bill given up, and never sent for the other (the server looks: %s)',
    async (checks) => {
      const { server, phone } = await momsPhone();
      server.checksAccount = checks;
      await type(phone, addBill(1));
      phone.session = ANA;
      phone.signIns += 1;
      expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 1 });
      expect(sentBy(phone)).toEqual([]);
      expect(server.landed.size).toBe(0);
      expect(await phone.memory.outbox()).toEqual([]);
      expect((await phone.memory.group(G))?.member.seat).toBe(seat(1));
    },
  );

  it('has it given up when the phone takes another name of the group', async () => {
    const { server, phone } = await momsPhone();
    server.addName(G, seat(4), 'Dad');
    await type(phone, addBill(1));
    server.enter(G, `d:${GUEST.tag}`, seat(4));
    phone.signIns += 1;
    expect((await phone.client.sync()).discarded).toBe(1);
    expect(sentBy(phone)).toEqual([]);
    expect(server.landed.size).toBe(0);
  });

  it.each([true, false])(
    'does not have a change that is under way made by the other (the server looks: %s)',
    async (checks) => {
      const { server, phone } = await momsPhone();
      server.checksAccount = checks;
      const at = uuid('thing', 9);
      server.putBill(G, at, bill(at, [seat(1), seat(2)]));
      const edit = { ...addBill(1), e: at, b: 1, ep: 1, s: bill(at, [seat(1), seat(2)], 777) };
      phone.script.push(() => {
        phone.session = ANA;
        phone.signIns += 1;
        return { kind: 'offline' };
      });
      expect(await phone.client.sendNow(edit as PhoneOp)).toEqual({ problem: 'identity' });
      expect(sentBy(phone)).toHaveLength(1);
      expect(server.landed.size).toBe(0);
    },
  );

  it('is known by the answer when nobody counted the sign-in', async () => {
    const { server, phone } = await momsPhone();
    phone.session = ANA;
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });

  it('has nothing sent when the sign-in comes between the choice of a batch and its sending', async () => {
    const { server, phone } = await momsPhone();
    server.checksAccount = false;
    await type(phone, addBill(1));
    const { groups } = phone.store;
    phone.store.groups = async () => {
      // The first answer named the guest; the bill is chosen and about to go.
      if (phone.requests.length === 1 && phone.signIns === 0) {
        phone.session = ANA;
        phone.signIns += 1;
      }
      return groups();
    };
    expect((await phone.client.sync()).discarded).toBe(1);
    expect(sentBy(phone)).toEqual([]);
    expect(server.landed.size).toBe(0);
  });

  it('keeps a bill when she signs up herself and keeps her name', async () => {
    const { server, phone } = await momsPhone();
    await type(phone, addSeat(1, seat(5)), addBill(2, [mom, seat(5)]));
    const account = uuid('account', 7);
    server.enter(G, `a:${account}`, mom);
    phone.session = { ...GUEST, account };
    phone.signIns += 1;
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(sentBy(phone)).toEqual([
      [uuid('op', 1), account],
      [uuid('op', 2), account],
    ]);
    expect(server.landed.get(uuid('op', 2))).toMatchObject({ account, seat: mom });
  });

  it('keeps the group she started, which only she can say is hers, and does not start it', async () => {
    const { server, phone } = await momsPhone();
    await type(phone, createGroup(1, G2));
    phone.session = ANA;
    phone.signIns += 1;
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(sentBy(phone)).toEqual([]);
    expect(server.groups.has(G2)).toBe(false);
    expect(await phone.memory.outbox()).toHaveLength(1);
  });
});

describe('a change made before the phone knew who was using it', () => {
  it('is not made for somebody who signs in meanwhile', async () => {
    const { server, phone } = world();
    phone.script.push(() => {
      phone.session = BRUNO;
      phone.signIns += 1;
      return { kind: 'offline' };
    });
    phone.script.push(() => null);
    const first = phone.client.sendNow(addBill(1));
    expect(await first).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });

  it('is not made for the second of two people the server names', async () => {
    const { server, phone } = world();
    phone.after = (_r, reply) => {
      phone.after = (_r2, late) => late;
      phone.session = BRUNO;
      return reply;
    };
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });
});

describe('a session that ended', () => {
  it('leaves an empty store when the device was revoked', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.before = answers(problem(401, 'device_revoked'));
    expect((await phone.client.sync()).status).toBe('device_revoked');
    expect(JSON.parse(phone.memory.dump())).toEqual(JSON.parse(EMPTY));
  });

  it('leaves the queue alone when it was signed out', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    const outbox = await phone.memory.outbox();
    phone.session = null;
    expect((await phone.client.sync()).status).toBe('signed_out');
    expect(await phone.memory.outbox()).toEqual(outbox);
    const empty = JSON.parse(EMPTY) as object;
    const kept = JSON.parse(phone.memory.dump()) as { outbox: object };
    expect(kept).toEqual({ ...empty, outbox: kept.outbox });
  });

  it('never gives what nobody\u{2019}s name was on to the next person', async () => {
    const { server, phone } = world();
    phone.session = null;
    await type(phone, createGroup(1, G2), addBill(2, [seat(1)], { g: G2 }));
    expect((await phone.client.sync()).status).toBe('signed_out');
    const reasons = async (): Promise<unknown[]> =>
      (await phone.memory.outbox()).map(({ reason }) => reason);
    expect(await reasons()).toEqual(['identity', 'identity']);
    phone.session = BRUNO;
    phone.signIns += 1;
    for (let n = 0; n < 2; n += 1) await phone.client.sync();
    expect(await reasons()).toEqual(['identity', 'identity']);
    expect(phone.requests.some(hasOps)).toBe(false);
    expect(server.groups.has(G2)).toBe(false);
  });

  it.each<[string, Reply, string]>([
    ['a page of 500', { kind: 'blocked', status: 500 }, 'waiting'],
    ['our 500', problem(500, 'internal'), 'waiting'],
    ['our 503', problem(503, 'maintenance', { retryAfter: 300 }), 'maintenance'],
    ['another 401', problem(401, 'token_invalid'), 'waiting'],
    ['a 403', problem(403, 'bad_origin'), 'waiting'],
    ['a 404', problem(404, 'not_found'), 'waiting'],
    ['no network', { kind: 'offline' }, 'offline'],
  ])('is not what %s means: everything stays', async (_name, reply, status) => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    const before = phone.memory.dump();
    phone.before = answers(reply);
    expect((await phone.client.sync()).status).toBe(status);
    const { meta, ...rest } = JSON.parse(phone.memory.dump()) as { meta: object };
    const { meta: old, ...was } = JSON.parse(before) as { meta: object };
    expect({ ...meta, nextAt: 0, backoff: 0 }).toEqual({ ...old, nextAt: 0, backoff: 0 });
    const calm = (value: unknown): unknown =>
      JSON.parse(JSON.stringify(value).replace(/"tries":\d+/g, '"tries":0'));
    expect(calm(rest)).toEqual(calm(was));
  });
});

describe('an answer to a question from before a sign-in', () => {
  /** Holds the answer of the next request back until the person has signed in. */
  function signInMeanwhile(phone: Phone, reply: Reply | null): void {
    phone.script.push(() => {
      phone.session = ANA;
      phone.signIns += 1;
      return reply;
    });
  }

  it.each([problem(401, 'signed_out'), problem(401, 'device_revoked')])(
    'ends nobody\u{2019}s session',
    async (late) => {
      const { server } = world();
      server.enter(G, `d:${GUEST.tag}`, seat(1));
      server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
      const phone = new Phone(server, GUEST);
      await phone.client.sync();
      await type(phone, addBill(1));
      const before = without(phone.memory.dump());
      signInMeanwhile(phone, late);
      const commits: unknown[] = [];
      const { commit } = phone.store;
      phone.store.commit = async (c) => {
        commits.push(c.wipe);
        await commit(c);
      };
      expect((await phone.client.sync()).status).toBe('done');
      expect(commits.every((wipe) => wipe === undefined)).toBe(true);
      expect(await phone.memory.outbox()).toEqual([]);
      expect(server.head(G, uuid('thing', 1))).toBeDefined();
      expect(before).not.toEqual(without(phone.memory.dump()));
      expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    },
  );

  it('is not stored either', async () => {
    const { server, phone } = world();
    phone.session = GUEST;
    server.enter(G, `d:${GUEST.tag}`, seat(2));
    phone.after = (_r, reply) => {
      if (phone.signIns > 0) return reply;
      phone.signIns += 1;
      phone.session = ANA;
      return reply;
    };
    await phone.client.sync();
    expect(phone.syncs.map(({ tag }) => tag).slice(0, 2)).toEqual([null, null]);
    expect((await phone.memory.meta()).identity).toEqual(ANA);
  });

  it('that comes while a group loads does not end the session', async () => {
    const { server, phone } = world();
    phone.before = (r) => {
      if (!r.path.includes('bootstrap') || phone.signIns > 0) return null;
      phone.signIns += 1;
      return problem(401, 'signed_out');
    };
    expect((await phone.client.sync()).status).toBe('done');
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });
});
