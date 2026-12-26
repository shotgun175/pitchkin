import type { JoinReply, SessionReply } from '@pitchkin/engine';
import { describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '../../../src/lib/sync/memory-store';
import { reviewList, takeDiscarded } from '../../../src/lib/sync/outbox';
import type { Identity } from '../../../src/lib/sync/types';
import { viewGroup } from '../../../src/lib/sync/view';
import { addBill, addComment, bill, G, G2, queued, seat, uuid } from './helpers/make';
import {
  addShared,
  ANA,
  answers,
  BRUNO,
  copyOf,
  GUEST,
  Killed,
  Phone,
  truthOf,
  type,
  world,
} from './helpers/phone';
import { LedgerServer, problem, type Session } from './helpers/server';

const { commit } = MemoryStore.prototype;
const mom = seat(3);
/** Mom as a guest on the device that a join made for her phone, and with an account on the same one. */
const NEXT: Session = { tag: BRUNO.tag, account: null };
const MOM: Session = { ...NEXT, account: uuid('account', 7) };

/** The server's answer to a join, a sign-in or a sign-up, which comes with a new cookie. */
function answered<T extends JoinReply | SessionReply>(
  phone: Phone,
  session: Session,
  answer: T,
): T {
  phone.session = session;
  phone.signIns += 1;
  return answer;
}

/** Joins as a name, which gives the phone a session. */
const join = (phone: Phone, session: Session, as = mom, g = G): Promise<unknown> =>
  phone.client.changeWho(() =>
    Promise.resolve(answered(phone, session, { group: g, seat: as, me: session })),
  );

/** What a sign-in answers. */
const signedIn = (session: Session): SessionReply => ({
  account: { id: session.account ?? '', name: 'Mom' },
  fresh: true,
  me: session,
});

/** Signs in or up with an account. */
const signIn = (
  phone: Phone,
  session: Session,
  more: { codes?: string[] } = {},
): Promise<unknown> =>
  phone.client.changeWho(() =>
    Promise.resolve(answered(phone, session, { ...signedIn(session), ...more })),
  );

/** Mom's phone as a guest, in a group with Ana and Bruno, after its first round. */
async function momsPhone(): Promise<{ server: LedgerServer; phone: Phone }> {
  const { server } = world();
  server.addName(G, mom, 'Mom');
  server.enter(G, `d:${GUEST.tag}`, mom);
  server.enter(G, `a:${MOM.account}`, mom);
  const phone = new Phone(server, GUEST);
  await phone.client.sync();
  return { server, phone };
}

/** Ends the session of the phone, which has not heard of it, and lets it in again as another device. */
async function rejoined(): Promise<{ server: LedgerServer; phone: Phone }> {
  const { server, phone } = await momsPhone();
  server.leave(G, `d:${GUEST.tag}`, 'link_reset');
  server.enter(G, `d:${NEXT.tag}`, mom);
  await join(phone, NEXT);
  return { server, phone };
}

/** What the phone keeps, but for the mark that a question has no answer yet, which has to be there. */
async function withoutMark(phone: Phone): Promise<unknown> {
  expect((await phone.memory.meta()).asked).toBe(true);
  const kept = new MemoryStore(phone.memory.dump());
  await kept.commit({ meta: { asked: false } });
  return JSON.parse(kept.dump());
}

const byOf = async (phone: Phone): Promise<unknown[]> =>
  (await phone.memory.outbox()).map(({ by }) => by);

describe('a join on a phone whose session is over', () => {
  it.each<[string, { codes?: string[] }]>([
    ['signs in', {}],
    ['signs up', { codes: ['AAAA-BBBB-CCCC-DDDD'] }],
  ])('keeps what is typed after it when she then %s', async (_what, more) => {
    const { server, phone } = await rejoined();
    await type(phone, addBill(1));
    expect(await byOf(phone)).toEqual([{ ...NEXT, seat: mom }]);
    await signIn(phone, MOM, more);
    expect((await reviewList(phone.memory)).mine).toHaveLength(1);
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...MOM, seat: mom });
  });

  it('is stored in one step, before anybody can type', async () => {
    const { server, phone } = await momsPhone();
    server.enter(G, `d:${NEXT.tag}`, mom);
    phone.commits = 0;
    await join(phone, NEXT);
    // The first one, before the request, only says that something was asked.
    expect(phone.commits).toBe(2);
    phone.commitsLeft = 1;
    await expect(join(phone, NEXT, seat(2))).rejects.toThrow(Killed);
    expect((await phone.memory.meta()).identity).toEqual(NEXT);
    expect((await phone.memory.group(G))?.member.seat).toBe(mom);
  });

  it('makes an account a guest where it joins under another name', async () => {
    const { server, phone } = world();
    server.addName(G, mom, 'Mom');
    await phone.client.sync();
    expect((await phone.memory.group(G))?.member).toMatchObject({ via: 'account' });
    await phone.client.changeWho(() => Promise.resolve({ group: G, seat: seat(1), me: ANA }));
    expect((await phone.memory.group(G))?.member).toMatchObject({ seat: seat(1), via: 'account' });
    await phone.client.changeWho(() => Promise.resolve({ group: G, seat: mom, me: ANA }));
    expect((await phone.memory.group(G))?.member).toMatchObject({ seat: mom, via: 'guest' });
  });

  it('leaves what was typed before it to whoever typed it', async () => {
    const { server, phone } = await momsPhone();
    await type(phone, addBill(1));
    server.enter(G, `d:${NEXT.tag}`, seat(2));
    await join(phone, NEXT, seat(2));
    expect(await byOf(phone)).toEqual([{ ...GUEST, seat: mom }]);
    expect(await phone.client.sync()).toMatchObject({ discarded: 1 });
    expect(server.landed.size).toBe(0);
  });

  it('keeps the group it opens and nothing else of the last session', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    server.addName(G, mom, 'Mom');
    server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
    await phone.client.sync();
    await type(phone, addBill(1));
    const [before, ops] = [await copyOf(phone, G), await phone.memory.ops(G, { limit: 99 })];
    server.enter(G, `d:${NEXT.tag}`, mom);
    await join(phone, NEXT);
    expect(await copyOf(phone, G)).toEqual(before);
    expect(await phone.memory.ops(G, { limit: 99 })).toEqual(ops);
    expect(await phone.memory.group(G2)).toBeNull();
    expect((await phone.memory.meta()).set).toBeNull();
    const dump = phone.memory.dump();
    expect((JSON.parse(dump) as { events: object }).events).toEqual({});
    expect((await phone.memory.group(G))?.member).toMatchObject({ seat: mom, via: 'guest' });
    // Ana's bill is not Mom's to see.
    expect((await viewGroup(phone.memory, G))?.entities.map(({ id }) => id)).toEqual([
      uuid('thing', 9),
    ]);
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 1 });
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('changes nothing when no answer comes, and is as good the second time', async () => {
    const { server, phone } = await momsPhone();
    const before = phone.memory.dump();
    server.enter(G, `d:${NEXT.tag}`, mom);
    // The Worker did its part and the phone has the cookie, but not the answer.
    const lost = await phone.client.changeWho(() => {
      phone.session = NEXT;
      return Promise.resolve(undefined);
    });
    expect(lost).toBeUndefined();
    expect(await withoutMark(phone)).toEqual(JSON.parse(before));
    await join(phone, NEXT);
    await type(phone, addBill(1));
    await signIn(phone, MOM);
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...MOM, seat: mom });
  });
});

describe('a join on a phone that has a session', () => {
  it('leaves the device, its groups and its queue as they were', async () => {
    const { server, phone } = await momsPhone();
    addShared(server, G2);
    server.addName(G2, mom, 'Mom');
    await type(phone, addBill(1));
    server.enter(G2, `d:${GUEST.tag}`, mom);
    const before = await copyOf(phone, G);
    await join(phone, GUEST, mom, G2);
    expect((await phone.memory.meta()).identity).toEqual(GUEST);
    expect(await copyOf(phone, G)).toEqual(before);
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...GUEST, seat: mom });
    expect(await copyOf(phone, G2)).toEqual(truthOf(server, G2));
  });

  it('under another name has what is typed after it made under that name', async () => {
    const { server, phone } = await momsPhone();
    server.addName(G, seat(4), 'Dad');
    server.enter(G, `d:${GUEST.tag}`, seat(4));
    await join(phone, GUEST, seat(4));
    await type(phone, addBill(1));
    expect(await byOf(phone)).toEqual([{ ...GUEST, seat: seat(4) }]);
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...GUEST, seat: seat(4) });
  });
});

describe('a join on a phone that does not have the group', () => {
  it('knows its name there at once, and has the rest after a round', async () => {
    const { server } = world();
    server.addName(G, mom, 'Mom');
    server.enter(G, `d:${NEXT.tag}`, mom);
    const phone = new Phone(server, null);
    await join(phone, NEXT);
    expect(await viewGroup(phone.memory, G)).toMatchObject({
      ...{ id: G, group: null, loading: true, seats: [], entities: [], balances: {} },
      member: { seat: mom, via: 'guest' },
    });
    await type(phone, addBill(1));
    expect(await byOf(phone)).toEqual([{ ...NEXT, seat: mom }]);
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0, gone: [] });
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...NEXT, seat: mom });
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('gives back what waited there since the group was lost', async () => {
    const { server, phone } = await momsPhone();
    const by = { ...GUEST, seat: mom };
    await phone.memory.commit({
      dropGroups: [{ g: G, keepOutbox: true }],
      outboxPut: [queued(addBill(1), 1, { by, reason: 'link_reset' })],
    });
    await join(phone, GUEST);
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...GUEST, seat: mom });
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('forgets the group again when the place in it is lost before the round', async () => {
    const { server } = world();
    server.addName(G, mom, 'Mom');
    server.enter(G, `d:${NEXT.tag}`, mom);
    const phone = new Phone(server, null);
    await join(phone, NEXT);
    server.leave(G, `d:${NEXT.tag}`, 'link_reset');
    expect(await phone.client.sync()).toMatchObject({ gone: [{ g: G, why: 'link_reset' }] });
    expect(await phone.memory.groups()).toEqual([]);
  });
});

describe('a sign-in', () => {
  it('of somebody else shows nothing of the last person, whose changes wait to be given up', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    await phone.client.sync();
    await type(phone, addBill(1));
    await phone.memory.commit({ meta: { discarded: 2 } });
    await signIn(phone, BRUNO);
    expect(await phone.memory.groups()).toEqual([]);
    const meta = await phone.memory.meta();
    expect(meta).toMatchObject({ identity: BRUNO, set: null, accountSeq: 0, discarded: 2 });
    expect(await byOf(phone)).toEqual([{ ...ANA, seat: seat(1) }]);
    expect((await reviewList(phone.memory)).mine).toEqual([]);
    expect((await phone.client.sync()).discarded).toBe(1);
    expect(await takeDiscarded(phone.memory)).toBe(3);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('of the same person on a new device brings back their changes', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    await signIn(phone, { ...ANA, tag: BRUNO.tag });
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
  });

  it('says that nobody can tell whose a change is that was typed before anybody was here', async () => {
    const { phone } = await momsPhone();
    const by = { tag: null, account: null, seat: null };
    await phone.memory.commit({ outboxPut: [queued(addBill(1), 1, { by })] });
    await signIn(phone, ANA_ELSEWHERE);
    expect((await reviewList(phone.memory)).nobodys.count).toBe(1);
  });
});

describe('whether the server has said which groups there are', () => {
  const isListed = async (phone: Phone): Promise<boolean> => (await phone.memory.meta()).listed;

  it('is known after an answer, and not after somebody came, also the same person', async () => {
    const { phone } = world();
    expect(await isListed(phone)).toBe(false);
    await phone.client.sync();
    expect(await isListed(phone)).toBe(true);
    for (const who of [ANA, BRUNO]) {
      await signIn(phone, who);
      expect(await isListed(phone)).toBe(false);
      await phone.client.sync();
      expect(await isListed(phone)).toBe(true);
    }
  });

  it('is not known after a session ended', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.session = null;
    await phone.client.sync();
    expect(await isListed(phone)).toBe(false);
  });
});

/** Ana on a device that is not Mom's. */
const ANA_ELSEWHERE: Identity = { account: ANA.account, tag: BRUNO.tag };

describe('a sign-out by hand', () => {
  it('leaves nothing on the phone but the count of what was given up', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    await phone.memory.commit({ meta: { discarded: 2 } });
    expect(await phone.client.changeWho(() => Promise.resolve(null))).toBeNull();
    const meta = await phone.memory.meta();
    expect(meta).toMatchObject({ identity: null, set: null, discarded: 3 });
    expect([await phone.memory.groups(), await phone.memory.outbox()]).toEqual([[], []]);
  });
});

describe('the lock around a change of who is here', () => {
  it('is held from before the request until the store has it', async () => {
    const { server, phone } = await momsPhone();
    server.enter(G, `d:${NEXT.tag}`, mom);
    const seen: string[] = [];
    await phone.client.changeWho(async () => {
      // The server has ended the old secret by now, so a round would hear that the session is over.
      seen.push((await phone.client.sync()).status);
      return answered(phone, NEXT, { group: G, seat: mom, me: NEXT });
    });
    expect(seen).toEqual(['busy']);
    expect((await phone.client.sync()).status).toBe('done');
  });

  it('is let go of when the request throws, or the app is stopped before the store has it', async () => {
    const { server, phone } = await momsPhone();
    const before = phone.memory.dump();
    const broken = phone.client.changeWho(() => Promise.reject(new Error('no network')));
    await expect(broken).rejects.toThrow('no network');
    // The answer to the first question is still missing, so the mark is there already.
    phone.commitsLeft = 0;
    server.enter(G, `d:${NEXT.tag}`, mom);
    await expect(join(phone, NEXT)).rejects.toThrow(Killed);
    expect(await withoutMark(phone)).toEqual(JSON.parse(before));
    phone.start();
    // The next answer of the server says who is here, as it always did.
    expect((await phone.client.sync()).status).toBe('done');
    expect((await phone.memory.meta()).identity).toEqual(NEXT);
  });

  it('has a change that was made for the last person refused', async () => {
    const { server, phone } = await momsPhone();
    server.enter(G, `d:${NEXT.tag}`, mom);
    const [, answer] = await Promise.all([join(phone, NEXT), phone.client.sendNow(addBill(1))]);
    expect(answer).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });
});

describe('the word that somebody has come in', () => {
  /** Ana's phone, and whoever its store had each time that this was said, and what a round heard then. */
  async function anas(): Promise<{ phone: Phone; said: [string, Promise<string>][] }> {
    const said: [string, Promise<string>][] = [];
    const { server } = world();
    const phone: Phone = new Phone(server, ANA, {
      welcomed: () => {
        const has = [ANA, NEXT].find(({ tag }) => phone.memory.dump().includes(`"tag":"${tag}"`));
        said.push([has?.tag ?? '', phone.client.sync().then(({ status }) => status)]);
      },
    });
    server.addName(G, mom, 'Mom');
    server.enter(G, `d:${NEXT.tag}`, mom);
    server.enter(G, `a:${MOM.account}`, mom);
    await phone.client.sync();
    await phone.client.sync();
    // Nobody was here before the first round.
    expect(await said.pop()?.[1]).toBe('busy');
    expect(said).toEqual([]);
    return { phone, said };
  }

  it.each<[string, (phone: Phone) => Promise<unknown>]>([
    ['a join', (phone) => join(phone, NEXT)],
    ['a sign-in', (phone) => signIn(phone, MOM)],
    ['a sign-up', (phone) => signIn(phone, MOM, { codes: ['one'] })],
    [
      'a round, after an answer that was lost',
      async (phone) => {
        await phone.client.changeWho(() => {
          phone.session = MOM;
          return Promise.resolve(undefined);
        });
        await phone.client.sync();
      },
    ],
  ])('comes once after %s, when it is stored and nobody else can come in', async (_way, come) => {
    const { phone, said } = await anas();
    await come(phone);
    expect(said.map(([tag]) => tag)).toEqual([NEXT.tag]);
    expect(await said[0]?.[1]).toBe('busy');
  });

  it.each<[string, (phone: Phone) => Promise<unknown>]>([
    ['is refused', (phone) => phone.client.changeWho(() => Promise.resolve('refused'))],
    ['has no answer', (phone) => phone.client.changeWho(() => Promise.resolve(undefined))],
    [
      'cannot be stored',
      async (phone) => {
        phone.commitsLeft = 1;
        await expect(signIn(phone, MOM)).rejects.toThrow(Killed);
      },
    ],
  ])('does not come when a sign-in %s', async (_how, ask) => {
    const { phone, said } = await anas();
    await ask(phone);
    expect(said).toEqual([]);
  });
});

describe('what somebody gave up for a sign-in without an answer', () => {
  /** Who the app was told is here, and how things stood on the phone then. */
  type Said = { me: Identity | null; stored: Identity | null; sent: number; waiting: number };
  /** Ana's phone with three bills, of which the app says that the first two were given up. */
  async function given(): Promise<{
    phone: Phone;
    said: Said[];
    drop: { ids: string[]; isOn: boolean };
  }> {
    const said: Said[] = [];
    const drop: { ids: string[]; isOn: boolean } = { ids: [], isOn: true };
    const { phone } = world({
      givenUp: {
        ids: () => drop.ids,
        decide: async (me) => {
          const waiting = (await phone.memory.outbox()).length;
          const { identity: stored } = await phone.memory.meta();
          said.push({ me, stored, sent: phone.syncs.flatMap(({ ops }) => ops).length, waiting });
          if (!drop.isOn) return;
          await phone.memory.commit({ outboxDel: drop.ids });
          drop.ids = [];
        },
      },
    });
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2), addBill(3));
    drop.ids = [uuid('op', 1), uuid('op', 2)];
    said.length = 0;
    phone.requests.length = 0;
    return { phone, said, drop };
  }
  const opsOf = (phone: Phone): string[][] => phone.syncs.map(({ ops }) => ops.map(({ id }) => id));

  it('is in no request before the server said who is here, and the app decides at once then', async () => {
    const { phone, said } = await given();
    await phone.client.sync();
    expect(opsOf(phone)[0]).toEqual([uuid('op', 3)]);
    expect(said[0]).toEqual({ me: ANA, stored: ANA, sent: 1, waiting: 2 });
    expect(opsOf(phone).flat()).toEqual([uuid('op', 3)]);
  });

  it('is decided on before anything is given up or sent for the next person', async () => {
    const { phone, said } = await given();
    phone.session = MOM;
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 1 });
    expect(said[0]).toMatchObject({ me: MOM, waiting: 3 });
    expect((await phone.memory.meta()).discarded).toBe(1);
  });

  it('is not sent for as long as the app holds it back, nor what needs it', async () => {
    const { phone, drop } = await given();
    drop.isOn = false;
    drop.ids = [uuid('op', 1)];
    await type(phone, addComment(4, uuid('thing', 1)));
    await phone.client.sync();
    await phone.client.sync();
    expect(opsOf(phone).flat()).toEqual([uuid('op', 2), uuid('op', 3)]);
    expect((await phone.memory.outbox()).map(({ id, reason }) => [id, reason])).toEqual([
      [uuid('op', 1), null],
      [uuid('op', 4), null],
    ]);
  });

  it('stays held back when its group left and is back, which ends every reason it had', async () => {
    const { phone, drop } = await given();
    drop.isOn = false;
    const server = (phone as unknown as { server: LedgerServer }).server;
    const reasons = async () => (await phone.memory.outbox()).map(({ reason }) => reason);
    phone.before = (r) =>
      ((r.body as { ops?: unknown[] }).ops ?? []).length > 0 ? { kind: 'offline' } : null;
    server.leave(G, `a:${ANA.account}`, 'removed');
    await phone.client.sync();
    phone.before = () => null;
    await phone.client.sync();
    expect(await reasons()).toEqual(['removed', 'removed', 'removed']);
    server.enter(G, `a:${ANA.account}`, seat(1));
    await phone.client.sync();
    await phone.client.sync();
    expect(await reasons()).toEqual([null, null]);
    expect([...server.landed.keys()]).toEqual([uuid('op', 3)]);
    drop.isOn = true;
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    expect(server.landed.size).toBe(1);
  });

  it('goes nowhere when the app cannot delete it', async () => {
    const { phone, drop } = await given();
    const error = new Error('no');
    vi.spyOn(phone.memory, 'commit').mockImplementation((c) =>
      c.outboxDel?.length === 2 ? Promise.reject(error) : Reflect.apply(commit, phone.memory, [c]),
    );
    await expect(phone.client.sync()).rejects.toBe(error);
    expect(drop.ids).toHaveLength(2);
    expect(opsOf(phone).flat()).toEqual([uuid('op', 3)]);
  });

  it.each(['signed_out', 'device_revoked'])(
    'is decided on before the store changes when nobody is here any more (%s)',
    async (code) => {
      const { phone, said } = await given();
      phone.before = answers(problem(401, code));
      await phone.client.sync();
      expect(said).toEqual([{ me: null, stored: ANA, sent: 1, waiting: 3 }]);
    },
  );
});
