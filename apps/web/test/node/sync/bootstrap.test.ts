import { balancesOf, type BootstrapReply, type OpRecord, type SyncReply } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import type { LocalEntity } from '../../../src/lib/sync/types';
import { viewGroup } from '../../../src/lib/sync/view';
import { addBill, bill, G, G2, seat, uuid } from './helpers/make';
import {
  addShared,
  copyOf,
  edited,
  Killed,
  type Phone,
  truthOf,
  type,
  world,
} from './helpers/phone';
import { problem, type LedgerServer } from './helpers/server';

const FIRST = `/api/groups/${G}/bootstrap`;
const page = (after: number): string => `${FIRST}?after=${uuid('thing', after)}`;

/** A bill of Ana and Bruno, the nth. */
function put(server: LedgerServer, n: number, tot = 1_000, g = G): OpRecord {
  return server.putBill(g, uuid('thing', n), bill(uuid('thing', n), [seat(1), seat(2)], tot));
}

/** A phone that has a group of `bills` bills, whose pages hold two each. */
async function synced(bills: number): Promise<{ server: LedgerServer; phone: Phone }> {
  const { server, phone } = world();
  server.limits.boot = 2;
  for (let n = 1; n <= bills; n += 1) put(server, n);
  await phone.client.sync();
  phone.requests.length = 0;
  return { server, phone };
}

/** Marks a group to load from the start. */
async function reload(phone: Phone): Promise<void> {
  const group = await phone.memory.group(G);
  await phone.memory.commit({ groups: [{ ...(group as NonNullable<typeof group>), loading: '' }] });
}

/** Stops the app once a page of a load is stored. */
async function stopAfter(phone: Phone, path: string): Promise<void> {
  const { before } = phone;
  let seen = false;
  phone.before = (r) => {
    if (seen) throw new Killed();
    seen = r.path === path;
    return null;
  };
  await expect(phone.client.sync()).rejects.toThrow(Killed);
  phone.before = before;
  phone.start();
  phone.requests.length = 0;
}

/** A bill the server does not have. */
const stray = (n: number, lastSeq = 2): LocalEntity => ({
  g: G,
  id: uuid('thing', n),
  kind: 'expense',
  rev: 1,
  lastSeq,
  state: bill(uuid('thing', n), [seat(1), seat(2)], 777),
  deleted: false,
  effect: { USD: { [seat(1)]: 389, [seat(2)]: -389 } },
});

describe('a group loads from the start', () => {
  it('when the phone does not have it', async () => {
    const { server, phone } = world();
    server.limits.boot = 2;
    for (let n = 1; n <= 5; n += 1) put(server, n);
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST, page(2), page(4)]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    expect((await phone.memory.group(G))?.loading).toBeNull();
  });

  it('when it is too far behind', async () => {
    const { server, phone } = await synced(1);
    server.limits.farBehind = 3;
    for (let n = 2; n <= 6; n += 1) put(server, n);
    await phone.client.sync();
    expect(phone.reads[0]).toBe(FIRST);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('when it was restored, whether the log is shorter or longer by now', async () => {
    for (const later of [0, 4]) {
      const { server, phone } = await synced(3);
      const copy = server.copy();
      put(server, 4);
      put(server, 1, 5_000);
      await phone.client.sync();
      server.restore(copy);
      for (let n = 0; n < later; n += 1) server.addName(G, seat(20 + n), 'Chandra');
      phone.requests.length = 0;
      await phone.client.sync();
      expect(phone.reads[0]).toBe(FIRST);
      expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
      expect((await phone.memory.group(G))?.epoch).toBe(2);
    }
  });

  it('when the phone is ahead of the server', async () => {
    const { server, phone } = await synced(1);
    const group = await phone.memory.group(G);
    await phone.memory.commit({ groups: [{ ...(group as NonNullable<typeof group>), cursor: 9 }] });
    await phone.client.sync();
    expect(phone.reads[0]).toBe(FIRST);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('when the phone is ahead, also when the server does not say so', async () => {
    const { server, phone } = await synced(1);
    const group = await phone.memory.group(G);
    await phone.memory.commit({ groups: [{ ...(group as NonNullable<typeof group>), cursor: 9 }] });
    phone.after = (r, reply) =>
      r.path === '/api/sync'
        ? edited(reply, ({ groups }) => {
            for (const row of groups) delete row.boot;
          })
        : reply;
    await phone.client.sync();
    expect(phone.reads[0]).toBe(FIRST);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('when its balances are not the server\u{2019}s, once', async () => {
    const { server, phone } = await synced(2);
    await phone.memory.commit({ entities: [stray(7)] });
    phone.start();
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));

    // A difference that stays does not load the group for ever.
    phone.after = (r, reply) =>
      r.path === '/api/sync'
        ? edited(reply, ({ groups }) => {
            for (const row of groups) row.balances = { USD: { [seat(1)]: 1, [seat(2)]: -1 } };
          })
        : reply;
    phone.start();
    phone.requests.length = 0;
    for (let n = 0; n < 3; n += 1) await phone.client.sync();
    expect(phone.reads).toEqual([FIRST]);
    put(server, 3);
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST]);
  });

  it('but not for a balance of nothing', async () => {
    const { phone } = await synced(1);
    phone.after = (_r, reply) =>
      edited(reply, ({ groups }) => {
        for (const row of groups) row.balances['EUR'] = { [seat(1)]: 0, [seat(2)]: 0 };
      });
    phone.start();
    await phone.client.sync();
    expect(phone.reads).toEqual([]);
  });

  it('when its balances are more than a number can hold', async () => {
    const { server, phone } = await synced(1);
    const huge = (n: number): LocalEntity => ({
      ...stray(n),
      effect: { USD: { [seat(1)]: Number.MAX_SAFE_INTEGER, [seat(2)]: -Number.MAX_SAFE_INTEGER } },
    });
    await phone.memory.commit({ entities: [huge(7), huge(8)] });
    phone.start();
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('when the server has more and sends nothing', async () => {
    const { server, phone } = await synced(1);
    put(server, 2);
    let once = true;
    phone.after = (r, reply) => {
      if (r.path !== '/api/sync' || !once) return reply;
      once = false;
      return edited(reply, (body: SyncReply) => void (body.ops = []));
    };
    await phone.client.sync();
    expect(phone.reads[0]).toBe(FIRST);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });
});

describe('a load that was stopped', () => {
  it('goes on where it was', async () => {
    const { server, phone } = await synced(6);
    await reload(phone);
    await stopAfter(phone, page(2));
    expect(await phone.memory.group(G)).toMatchObject({ loading: uuid('thing', 4) });
    await phone.client.sync();
    expect(phone.reads).toEqual([page(4)]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('drops what the server does not have with the page that covers it', async () => {
    const { server, phone } = await synced(2);
    for (const n of [4, 6, 8]) put(server, n);
    await phone.client.sync();
    await phone.memory.commit({ entities: [stray(3), stray(5), stray(99)] });
    await reload(phone);
    await stopAfter(phone, FIRST);
    const ids = async (): Promise<string[]> =>
      (await phone.memory.entities(G)).map(({ id }) => id).sort();
    const numbered = (...list: number[]): string[] => list.map((n) => uuid('thing', n));
    expect(await ids()).toEqual(numbered(1, 2, 3, 4, 5, 6, 8, 99));
    await phone.client.sync();
    expect(await ids()).toEqual(numbered(1, 2, 4, 6, 8));
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('misses nothing that happened between its pages', async () => {
    const { server, phone } = await synced(5);
    await reload(phone);
    await stopAfter(phone, FIRST);
    const { cursor } = (await phone.memory.group(G)) as { cursor: number };
    put(server, 1, 4_000);
    put(server, 5, 6_000);
    put(server, 7);
    server.remove(G, uuid('thing', 2));
    await phone.client.sync();
    expect((await phone.memory.group(G))?.cursor).toBeGreaterThanOrEqual(cursor + 4);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('shows the balances and the head of its first page meanwhile', async () => {
    const { server, phone } = await synced(3);
    await reload(phone);
    // Something happens between the sync that lists the group and the page.
    phone.script.push(
      () => null,
      () => {
        put(server, 4, 500);
        return null;
      },
    );
    await stopAfter(phone, FIRST);
    expect((await phone.memory.group(G))?.cursor).toBe(server.fold(G).headSeq);
    const group = await phone.memory.group(G);
    expect(group?.loading).not.toBeNull();
    expect(group?.member).toMatchObject({
      head_seq: group?.cursor,
      balances: balancesOf(server.fold(G)),
    });
  });

  it('keeps a bill that lands below a cursor of before a restore', async () => {
    const { server, phone } = world();
    const copy = server.copy();
    for (let n = 1; n <= 3; n += 1) put(server, n);
    await phone.client.sync();
    server.restore(copy);
    await type(phone, addBill(9));
    phone.before = (r) =>
      r.path === FIRST ? problem(429, 'daily_cap', { retryAfter: 7_200 }) : null;
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    expect(await phone.memory.entity(G, uuid('thing', 9))).toMatchObject({ rev: 1 });
  });

  it('is followed by one more pull, for what happened while the pages came', async () => {
    const { server, phone } = await synced(5);
    await reload(phone);
    phone.after = (r, reply) => {
      if (r.path === page(4)) put(server, 1, 4_000);
      return reply;
    };
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST, page(2), page(4)]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('starts over when the group was restored in between', async () => {
    const { server, phone } = await synced(5);
    const copy = server.copy();
    put(server, 9);
    await phone.client.sync();
    await reload(phone);
    await stopAfter(phone, FIRST);
    server.restore(copy);
    // The restore is only seen by the page itself.
    let once = true;
    phone.after = (r, reply) => {
      if (r.path !== '/api/sync' || !once) return reply;
      once = false;
      return edited(reply, ({ groups }) => {
        for (const row of groups) {
          Object.assign(row, { epoch: 1, head_seq: 9 });
          delete row.boot;
        }
      });
    };
    await phone.client.sync();
    expect(phone.reads.slice(0, 2)).toEqual([page(2), FIRST]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });
});

describe('a load after a restore', () => {
  it('replaces later rows, and forgets the old ops and redactions', async () => {
    const { server, phone } = await synced(2);
    const copy = server.copy();
    put(server, 1, 8_000);
    server.redact(G, uuid('thing', 2), { d: '' });
    put(server, 1, 9_000);
    await phone.client.sync();
    expect(await phone.memory.entity(G, uuid('thing', 1))).toMatchObject({ rev: 3, lastSeq: 8 });
    server.restore(copy);
    await phone.client.sync();
    expect(await phone.memory.entity(G, uuid('thing', 1))).toMatchObject({ rev: 1, lastSeq: 4 });
    expect((await phone.memory.group(G))?.redactions).toEqual([]);
    const cached = await phone.memory.ops(G, { limit: 100 });
    expect(cached.map(({ seq }) => seq)).toEqual([5, 4, 3, 2, 1]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('keeps the redactions at the same epoch', async () => {
    const { server, phone } = await synced(2);
    server.redact(G, uuid('thing', 2), { d: '' });
    await phone.client.sync();
    const { redactions } = (await phone.memory.group(G)) as { redactions: unknown[] };
    // The event itself is no longer among the latest ops of the page.
    server.limits.recent = 1;
    server.rename(G, seat(2), 'Bo');
    await reload(phone);
    await phone.client.sync();
    expect(redactions).toHaveLength(1);
    expect((await phone.memory.group(G))?.redactions).toEqual(redactions);
  });

  it('cleans the cached ops of what was redacted since', async () => {
    const { server, phone } = await synced(1);
    server.putBill(
      G,
      uuid('thing', 2),
      bill(uuid('thing', 2), [seat(1), seat(2)], 900, 'SENTINEL'),
    );
    await phone.client.sync();
    expect(phone.memory.dump()).toContain('SENTINEL');
    server.redact(G, uuid('thing', 2), { d: '' });
    server.limits.recent = 1;
    await reload(phone);
    await phone.client.sync();
    expect(await phone.memory.opsOf(G, uuid('thing', 2))).toHaveLength(1);
    expect(phone.memory.dump()).not.toContain('SENTINEL');
  });

  it('forgets the files that were deleted since', async () => {
    const { server, phone } = await synced(1);
    const dropped: string[] = [];
    const { commit } = phone.store;
    phone.store.commit = async (c) => {
      dropped.push(...(c.dropFiles ?? []));
      await commit(c);
    };
    const purge = (n: number): void => {
      const state = { id: uuid('thing', n) };
      const at = { entityKind: 'event', entityId: G } as const;
      server.write(G, { id: uuid('op', n), kind: 'file.purge', ...at, state });
    };
    purge(700);
    await phone.client.sync();
    expect(dropped).toEqual([uuid('thing', 700)]);
    purge(701);
    await reload(phone);
    await phone.client.sync();
    expect(dropped).toContain(uuid('thing', 701));
  });

  it('drops cached ops that a gap leaves without the redactions in it', async () => {
    const { server, phone } = await synced(2);
    server.limits.recent = 2;
    server.limits.farBehind = 1;
    server.redact(G, uuid('thing', 2), { d: '' });
    for (let n = 0; n < 4; n += 1) server.addName(G, seat(20 + n), 'Chandra');
    await phone.client.sync();
    const cached = await phone.memory.ops(G, { limit: 100 });
    expect(cached.map(({ seq }) => seq)).toEqual([10, 9]);
  });
});

describe('a load that the server does not serve', () => {
  it('keeps the old copy, and goes on when it may', async () => {
    const { server, phone } = await synced(3);
    const before = await copyOf(phone, G);
    await reload(phone);
    phone.before = (r) =>
      r.path === FIRST ? problem(429, 'daily_cap', { retryAfter: 7_200 }) : null;
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(await copyOf(phone, G)).toEqual(before);
    expect((await phone.memory.group(G))?.loading).toBe('');
    phone.requests.length = 0;
    phone.before = () => null;
    phone.clock.advance(7_199_000);
    await phone.client.sync();
    expect(phone.reads).toEqual([]);
    // Ten minutes at most come on top, so that not every phone asks at once.
    phone.clock.advance(601_000);
    await phone.client.sync();
    expect(phone.reads[0]).toBe(FIRST);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('does not keep the other groups from loading', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    put(server, 1, 500, G2);
    phone.before = (r) => (r.path === FIRST ? problem(500, 'internal') : null);
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(await copyOf(phone, G2)).toEqual(truthOf(server, G2));
    expect((await phone.memory.group(G))?.loading).toBe('');
    phone.before = () => null;
    phone.clock.advance(3_600_000);
    await phone.client.sync();
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('gives up for now when nothing loads', async () => {
    const { server, phone } = world();
    for (let n = 2; n <= 20; n += 1) addShared(server, uuid('group', n));
    phone.before = (r) => (r.path === '/api/sync' ? null : problem(500, 'internal'));
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(phone.reads.length).toBeLessThan(5);
  });

  it.each([
    ['of another group', (body: BootstrapReply) => void (body.g = G2)],
    ['without its first part', (body: BootstrapReply) => void (body.first = null)],
    [
      'with a row of another group',
      (body: BootstrapReply) => void Object.assign(body.ops[0] as OpRecord, { group_id: G2 }),
    ],
    [
      'with a recent op of another group',
      (body: BootstrapReply) =>
        void Object.assign(body.first?.recent.at(-1) as OpRecord, { group_id: G2 }),
    ],
  ])('stores nothing of a page %s', async (_name, damage) => {
    const { phone } = await synced(3);
    const before = await copyOf(phone, G);
    await reload(phone);
    phone.after = (r, reply) => {
      if (r.path !== FIRST || reply.kind !== 'ok') return reply;
      const body = JSON.parse(JSON.stringify(reply.body)) as BootstrapReply;
      damage(body);
      return { kind: 'ok', body };
    };
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST]);
    expect(await copyOf(phone, G)).toEqual(before);
  });

  it('does not go round in circles with pages that do not go on', async () => {
    const { phone } = await synced(5);
    await reload(phone);
    phone.after = (r, reply) => {
      if (r.path !== page(2) || reply.kind !== 'ok') return reply;
      return { kind: 'ok', body: { ...(reply.body as BootstrapReply), after: uuid('thing', 2) } };
    };
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST, page(2)]);
    expect((await phone.memory.group(G))?.loading).toBe(uuid('thing', 2));
  });

  it('asks for an update when a page holds what it cannot read', async () => {
    const { phone } = await synced(1);
    await reload(phone);
    const before = await copyOf(phone, G);
    phone.after = (r, reply) => {
      if (r.path !== FIRST || reply.kind !== 'ok') return reply;
      const body = JSON.parse(JSON.stringify(reply.body)) as BootstrapReply;
      Object.assign(body.first?.recent[0] as OpRecord, { schema_v: 2 });
      return { kind: 'ok', body };
    };
    expect((await phone.client.sync()).status).toBe('refresh');
    expect(await copyOf(phone, G)).toEqual(before);
    expect((await phone.memory.meta()).refresh?.version).toBe('1.0.0');
  });

  it('learns that the group left before the load began', async () => {
    const { server, phone } = await synced(1);
    await reload(phone);
    server.leave(G, `a:${uuid('account', 1)}`, 'claimed');
    expect((await phone.client.sync()).gone).toEqual([{ g: G, why: 'claimed' }]);
    expect(await phone.memory.groups()).toEqual([]);
  });

  it('learns that the group left while its load has to wait', async () => {
    const { server, phone } = await synced(1);
    await reload(phone);
    phone.before = (r) =>
      r.path === FIRST ? problem(429, 'daily_cap', { retryAfter: 80_000 }) : null;
    await phone.client.sync();
    server.leave(G, `a:${uuid('account', 1)}`, 'removed');
    expect((await phone.client.sync()).gone).toEqual([{ g: G, why: 'removed' }]);
    expect(await phone.memory.groups()).toEqual([]);
  });

  it('learns why the group is gone when it is', async () => {
    const { server, phone } = await synced(1);
    await type(phone, addBill(9));
    await reload(phone);
    phone.before = (r) => {
      if (r.path === FIRST) server.leave(G, `a:${uuid('account', 1)}`, 'removed');
      return null;
    };
    const outcome = await phone.client.sync();
    expect(outcome.gone).toEqual([{ g: G, why: 'removed' }]);
    expect(await phone.memory.group(G)).toBeNull();
  });
});

describe('a load of any balances', () => {
  it('has no trouble with sums that are too large part way', async () => {
    const { server, phone } = world();
    server.limits.boot = 2;
    const most = 9_000_000_000_000_000;
    // Three bills and three refunds: nobody owes anything, but the first three are over the top.
    for (let n = 1; n <= 6; n += 1) {
      const state = bill(uuid('thing', n), [seat(1), seat(2)], most);
      server.putBill(G, uuid('thing', n), n <= 3 ? state : { ...state, ref: 1 });
    }
    put(server, 7, 300);
    expect((await phone.client.sync()).status).toBe('done');
    expect(phone.reads.filter((path) => path === FIRST)).toHaveLength(1);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    const view = await viewGroup(phone.memory, G);
    expect(view?.balances).toEqual({ USD: { [seat(1)]: 150, [seat(2)]: -150 } });
    expect(view?.balances).toEqual(balancesOf(server.fold(G)));
  });
});
