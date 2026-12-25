import type { JoinReply, PhoneOp, SessionReply } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { reviewList, takeDiscarded } from '../../../src/lib/sync/outbox';
import type { LocalGroup } from '../../../src/lib/sync/types';
import { addBill, addSeat, G, G2, seat, uuid } from './helpers/make';
import { addShared, ANA, answers, BRUNO, GUEST, Killed, Phone, type, world } from './helpers/phone';
import { problem, type LedgerServer, type Session } from './helpers/server';

const [mom, dad] = [seat(3), seat(4)];
/** The same phone as the new device that a join makes of it when its session is over. */
const NEXT: Session = { tag: BRUNO.tag, account: null };

/** Takes the first bill away, which can only be sent at once. */
const deleteBill: PhoneOp = {
  id: uuid('op', 2),
  ...{ g: G, at: TEST_EPOCH, k: 'expense.delete', e: uuid('thing', 1), b: 1, ep: 1 },
};

/** Mom's phone as a guest, up to date in a group where Dad has a name too. */
async function momsPhone(): Promise<{ server: LedgerServer; phone: Phone }> {
  const { server } = world();
  server.addName(G, mom, 'Mom');
  server.addName(G, dad, 'Dad');
  server.enter(G, `d:${GUEST.tag}`, mom);
  const phone = new Phone(server, GUEST);
  await phone.client.sync();
  return { server, phone };
}

/** Joins as Dad. The Worker does its part, and the phone hears nothing of it. */
async function joinUnheard(server: LedgerServer, phone: Phone, session = GUEST): Promise<void> {
  await phone.client.changeWho(() => {
    server.enter(G, `d:${session.tag}`, dad);
    phone.session = session;
    return Promise.resolve(undefined);
  });
}

/** Asks for something that never reaches the Worker. */
const askInVain = (phone: Phone): Promise<unknown> =>
  phone.client.changeWho(() => Promise.resolve(undefined));

/** What a sign-in answers. */
const signedIn = (session: Session): SessionReply => ({
  account: { id: session.account ?? '', name: 'Somebody' },
  fresh: true,
  me: session,
});

/** Signs in, and hears so. */
const signIn = (phone: Phone, session: Session): Promise<unknown> =>
  phone.client.changeWho(() => {
    phone.session = session;
    phone.signIns += 1;
    return Promise.resolve(signedIn(session));
  });

/** Checks that nothing was sent or given up, and that one change is on the list of nobody's. */
async function expectNobodys(server: LedgerServer, phone: Phone): Promise<void> {
  expect(await phone.client.sync()).toMatchObject({ status: 'waiting', discarded: 0 });
  expect(server.landed.size).toBe(0);
  const { mine, nobodys } = await reviewList(phone.memory);
  expect([mine, nobodys.ids]).toEqual([[], [uuid('op', 1)]]);
  expect((await phone.memory.outbox())[0]).toMatchObject({
    by: { tag: null, account: null, seat: null },
    reason: 'identity',
  });
}

/** Checks that the change was sent as Mom's, and that nothing is in doubt anymore. */
async function expectSent(server: LedgerServer, phone: Phone, by = GUEST): Promise<void> {
  expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
  expect(server.landed.get(uuid('op', 1))).toEqual({ ...by, seat: mom });
  expect(await phone.memory.outbox()).toEqual([]);
  expect((await phone.memory.meta()).asked).toBe(false);
}

describe('a change typed after a join whose answer was lost', () => {
  it('is nobody\u{2019}s when the phone has another name by then', async () => {
    const { server, phone } = await momsPhone();
    await joinUnheard(server, phone);
    await type(phone, addBill(1));
    expect((await phone.memory.outbox())[0]).toMatchObject({ by: { ...GUEST, seat: mom } });
    await expectNobodys(server, phone);
  });

  it('is nobody\u{2019}s when the phone is another device with another name by then', async () => {
    const { server, phone } = await momsPhone();
    server.leave(G, `d:${GUEST.tag}`, 'link_reset');
    await joinUnheard(server, phone, NEXT);
    await type(phone, addBill(1));
    await expectNobodys(server, phone);
  });

  it('is sent when the join never left the phone', async () => {
    const { server, phone } = await momsPhone();
    await askInVain(phone);
    await type(phone, addBill(1));
    await expectSent(server, phone);
  });

  it('is sent when the join was for the name that the phone had', async () => {
    const { server, phone } = await momsPhone();
    server.leave(G, `d:${GUEST.tag}`, 'link_reset');
    server.enter(G, `d:${NEXT.tag}`, mom);
    await phone.client.changeWho(() => {
      phone.session = NEXT;
      return Promise.resolve(undefined);
    });
    await type(phone, addBill(1));
    await expectSent(server, phone, NEXT);
  });

  it('waits for an answer before it goes out', async () => {
    const { phone } = await momsPhone();
    await askInVain(phone);
    await type(phone, addSeat(2, seat(5)), addBill(1, [mom, seat(5)]));
    const before = phone.syncs.length;
    await phone.client.sync();
    expect(phone.syncs.slice(before).map(({ ops }) => ops.length)).toEqual([0, 2]);
  });

  it('is nobody\u{2019}s when the join is asked again and heard', async () => {
    const { server, phone } = await momsPhone();
    await joinUnheard(server, phone);
    await type(phone, addBill(1));
    const again: JoinReply = { group: G, seat: dad, me: GUEST };
    await phone.client.changeWho(() => Promise.resolve(again));
    expect((await reviewList(phone.memory)).mine).toEqual([]);
    await expectNobodys(server, phone);
  });

  it('stays in doubt when a later join elsewhere is heard', async () => {
    const { server, phone } = await momsPhone();
    addShared(server, G2);
    server.addName(G2, mom, 'Mom');
    await joinUnheard(server, phone);
    server.enter(G2, `d:${GUEST.tag}`, mom);
    await phone.client.changeWho(() => Promise.resolve({ group: G2, seat: mom, me: GUEST }));
    await type(phone, addBill(1));
    await expectNobodys(server, phone);
  });

  it('stays in doubt when the server speaks of another group only', async () => {
    const { server, phone } = await momsPhone();
    addShared(server, G2);
    server.addName(G2, mom, 'Mom');
    server.enter(G2, `d:${GUEST.tag}`, mom);
    await phone.client.sync();
    await askInVain(phone);
    await type(phone, addBill(1));
    server.leave(G, `d:${GUEST.tag}`, 'claimed');
    // The other group has to be loaded, which brings the queue up to date as well.
    const other = (await phone.memory.group(G2)) as LocalGroup;
    await phone.memory.commit({ groups: [{ ...other, loading: '' }] });
    await phone.client.sendNow({ ...deleteBill, g: G2 });
    expect((await phone.memory.group(G2))?.loading).toBeNull();
    expect((await phone.memory.outbox())[0]).toMatchObject({ doubt: true });
    server.enter(G, `d:${GUEST.tag}`, dad);
    await phone.client.changeWho(() => Promise.resolve({ group: G, seat: dad, me: GUEST }));
    await expectNobodys(server, phone);
  });

  it('waits as long as its group is away, and is nobody\u{2019}s under another name', async () => {
    const { server, phone } = await momsPhone();
    await askInVain(phone);
    await type(phone, addBill(1));
    server.leave(G, `d:${GUEST.tag}`, 'link_reset');
    expect(await phone.client.sync()).toMatchObject({ status: 'waiting', discarded: 0 });
    expect((await phone.memory.outbox())[0]).toMatchObject({ reason: 'link_reset', doubt: true });
    server.enter(G, `d:${GUEST.tag}`, dad);
    await expectNobodys(server, phone);
  });
});

describe('the mark of a question without an answer', () => {
  it('holds when the app is stopped after the answer, and in another tab', async () => {
    const { server, phone } = await momsPhone();
    server.enter(G, `d:${GUEST.tag}`, dad);
    // The mark is stored, and the answer is not.
    phone.commitsLeft = 1;
    const answer: JoinReply = { group: G, seat: dad, me: GUEST };
    await expect(phone.client.changeWho(() => Promise.resolve(answer))).rejects.toThrow(Killed);
    phone.start();
    await type(phone, addBill(1));
    await expectNobodys(server, phone);
  });

  it('is there before the request goes, and stays when the request throws', async () => {
    const { phone } = await momsPhone();
    const seen: boolean[] = [];
    const asking = phone.client.changeWho(async () => {
      seen.push((await phone.memory.meta()).asked);
      throw new Error('no network');
    });
    await expect(asking).rejects.toThrow('no network');
    expect([seen, (await phone.memory.meta()).asked]).toEqual([[true], true]);
  });

  it('goes with an answer, and with a refusal', async () => {
    const { server, phone } = await momsPhone();
    expect(await phone.client.changeWho(() => Promise.resolve('refused'))).toBe('refused');
    expect((await phone.memory.meta()).asked).toBe(false);
    server.enter(G, `d:${GUEST.tag}`, dad);
    await phone.client.changeWho(() => Promise.resolve({ group: G, seat: dad, me: GUEST }));
    expect((await phone.memory.meta()).asked).toBe(false);
    await type(phone, addBill(1));
    await phone.client.sync();
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...GUEST, seat: dad });
  });

  it('stays when a refusal says nothing of the question before it', async () => {
    const { server, phone } = await momsPhone();
    await joinUnheard(server, phone);
    await phone.client.changeWho(() => Promise.resolve('refused'));
    await type(phone, addBill(1));
    await expectNobodys(server, phone);
  });

  it('stays when the answer does not say who is here', async () => {
    const { server, phone } = await momsPhone();
    server.enter(G, `d:${GUEST.tag}`, dad);
    const cut = { group: G, seat: dad } as unknown as JoinReply;
    await phone.client.changeWho(() => Promise.resolve(cut));
    expect((await phone.memory.meta()).identity).toEqual(GUEST);
    await type(phone, addBill(1));
    await expectNobodys(server, phone);
  });

  it('stays while no round gets through', async () => {
    const { server, phone } = await momsPhone();
    await joinUnheard(server, phone);
    phone.script.push(() => ({ kind: 'offline' }));
    expect((await phone.client.sync()).status).toBe('offline');
    await type(phone, addBill(1));
    await expectNobodys(server, phone);
  });
});

describe('a change typed after a sign-in or a sign-out whose answer was lost', () => {
  it('is nobody\u{2019}s when somebody else is here by then', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await phone.client.changeWho(() => {
      phone.session = BRUNO;
      return Promise.resolve(undefined);
    });
    await type(phone, addBill(1));
    await expectNobodys(server, phone);
  });

  it('is nobody\u{2019}s when the phone was signed out and somebody else signs in', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await phone.client.changeWho(() => {
      phone.session = null;
      return Promise.resolve(undefined);
    });
    await type(phone, addBill(1));
    expect(await phone.client.sync()).toMatchObject({ status: 'signed_out', discarded: 0 });
    await signIn(phone, BRUNO);
    await expectNobodys(server, phone);
  });

  it('is sent when the same person signs in again', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await phone.client.changeWho(() => {
      phone.session = null;
      return Promise.resolve(undefined);
    });
    await type(phone, addBill(1));
    await phone.client.sync();
    const again = { ...ANA, tag: BRUNO.tag };
    await signIn(phone, again);
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...again, seat: seat(1) });
  });
});

describe('a sign-out whose answer was lost, on a phone that is signed out from then on', () => {
  it('leaves nothing, and says how many changes went with it', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    await askInVain(phone);
    await type(phone, addBill(2), addBill(3));
    phone.before = answers(problem(401, 'device_revoked'));
    const outcome = await phone.client.sync();
    expect(outcome).toMatchObject({ status: 'device_revoked', discarded: 3 });
    expect(await phone.memory.outbox()).toEqual([]);
    expect(await takeDiscarded(phone.memory)).toBe(3);
  });
});

describe('a change sent at once after a join whose answer was lost', () => {
  it('goes out when the phone has the same name still', async () => {
    const { server, phone } = await momsPhone();
    await type(phone, addBill(1));
    await phone.client.sync();
    await askInVain(phone);
    expect(await phone.client.sendNow(deleteBill)).toMatchObject({ result: { status: 200 } });
    expect(server.landed.get(uuid('op', 2))).toEqual({ ...GUEST, seat: mom });
  });

  it('is refused when the phone has another name by then', async () => {
    const { server, phone } = await momsPhone();
    await type(phone, addBill(1));
    await phone.client.sync();
    await joinUnheard(server, phone);
    expect(await phone.client.sendNow(deleteBill)).toEqual({ problem: 'identity' });
    expect(server.landed.has(uuid('op', 2))).toBe(false);
  });

  it('is refused still when a join after that one was heard', async () => {
    const { server, phone } = await momsPhone();
    addShared(server, G2);
    server.addName(G2, mom, 'Mom');
    await joinUnheard(server, phone);
    server.enter(G2, `d:${GUEST.tag}`, mom);
    await phone.client.changeWho(() => Promise.resolve({ group: G2, seat: mom, me: GUEST }));
    // The screen still says Mom, who is Dad to the server by now.
    expect((await phone.memory.group(G))?.member.seat).toBe(mom);
    expect(await phone.client.sendNow(deleteBill)).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });
});

describe('a change of who is here that the phone never asked for', () => {
  it('leaves what a guest typed to nobody when an older ledger brings another name back', async () => {
    const { server, phone } = await momsPhone();
    await type(phone, addBill(1));
    server.enter(G, `d:${GUEST.tag}`, dad);
    await expectNobodys(server, phone);
  });

  it('leaves what an account typed to it when an older ledger knows the phone as a guest', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    server.enter(G, `d:${GUEST.tag}`, seat(2));
    phone.session = GUEST;
    expect(await phone.client.sync()).toMatchObject({ status: 'waiting', discarded: 0 });
    expect((await reviewList(phone.memory)).nobodys.count).toBe(1);
    await signIn(phone, ANA);
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(server.landed.get(uuid('op', 1))).toEqual({ ...ANA, seat: seat(1) });
  });
});
