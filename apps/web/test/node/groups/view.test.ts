import type { GoneReason, PhoneOp } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import {
  currencyOf,
  goneKey,
  peopleOf,
  readGroup,
  refusalKey,
  type GroupRead,
  type Person,
} from '../../../src/lib/groups/view';
import { enqueue } from '../../../src/lib/sync/outbox';
import type { OutboxItem, OutboxReason } from '../../../src/lib/sync/types';
import { addBill, addSeat, createGroup, G, G2, queued, seat, uuid } from '../sync/helpers/make';
import { ANA, GUEST, type Phone, world } from '../sync/helpers/phone';

/** A phone that has synced, with changes in its queue that nobody has sent. */
async function phoneWith(...ops: PhoneOp[]): Promise<Phone> {
  const { phone } = world();
  await phone.client.sync();
  for (const op of ops) await enqueue(phone.memory, op, 5);
  return phone;
}
const people = async (phone: Phone, g = G): Promise<Person[]> =>
  peopleOf(await readGroup(phone.memory, g), 'en');
/** Says in the queue that the server refused something. */
async function refuse(phone: Phone, n: number, reason: OutboxReason): Promise<void> {
  const item = (await phone.memory.outbox()).find(({ id }) => id === uuid('op', n));
  if (item === undefined) throw new Error('there is no such item');
  await phone.memory.commit({ outboxPut: [{ ...item, reason }] });
}

describe('the people of a group', () => {
  it('are in the order of their names, whoever is here first', async () => {
    const { server, phone } = world();
    const [me = ''] = [...(server.groups.get(G)?.places.values() ?? [])];
    server.rename(G, me, 'Zoe');
    for (const [n, name] of ['\u{C9}lodie', 'bo', 'Ana', 'Fatou', 'Ana 10', 'Ana 9'].entries())
      server.addName(G, seat(20 + n), name);
    await phone.client.sync();
    const all = await people(phone);
    expect(all[0]).toMatchObject({ id: me, name: 'Zoe', isYou: true });
    const rest = all.slice(1).map(({ name }) => name);
    const others = ['Ana', 'Ana 9', 'Ana 10', 'bo', '\u{C9}lodie', 'Fatou'];
    expect(rest.filter((name) => others.includes(name))).toEqual(others);
    expect(all.filter(({ isYou }) => isYou)).toHaveLength(1);
  });

  it('are the active ones only', async () => {
    const { server, phone } = world();
    server.addName(G, seat(20), 'Gone');
    server.write(G, {
      ...{ id: uuid('op', 90), kind: 'seat.set', entityKind: 'seat', entityId: seat(20) },
      state: { name: 'Gone', st: 'removed' },
    });
    await phone.client.sync();
    expect((await people(phone)).map(({ name }) => name)).not.toContain('Gone');
  });

  it('say who waits to be sent, who was refused, and who has an account', async () => {
    const phone = await phoneWith(
      addSeat(1, seat(21), { name: 'Cleo' }),
      addSeat(2, seat(22), { name: 'Dario' }),
    );
    await refuse(phone, 2, 'seat_cap');
    const all = await people(phone);
    const named = (name: string): Person | undefined => all.find((each) => each.name === name);
    expect(named('Cleo')).toMatchObject({ item: uuid('op', 1), reason: null, hasAccount: false });
    expect(named('Dario')).toMatchObject({ item: uuid('op', 2), reason: 'seat_cap' });
    expect(all[0]).not.toHaveProperty('item');
  });

  it('say of nobody in a new group what the group says already', async () => {
    const phone = await phoneWith(
      createGroup(1, G2),
      addSeat(2, seat(21), { g: G2, name: 'Cleo' }),
    );
    const read = await readGroup(phone.memory, G2);
    expect(read.view?.item).toBe(uuid('op', 1));
    const [you, cleo] = peopleOf(read, 'en');
    expect(you).toMatchObject({ name: 'Bruno', isYou: true });
    expect(you).not.toHaveProperty('item');
    expect(cleo).toMatchObject({ name: 'Cleo', item: uuid('op', 2) });
  });

  it('tell two who look alike apart by the day they came', async () => {
    const { server, phone } = world();
    const op = server.addName(G, seat(21), 'Sam');
    server.addName(G, seat(22), 'Cleo');
    await phone.client.sync();
    expect((await people(phone)).every((each) => !('added' in each))).toBe(true);
    // Cyrillic letters, on the way to the server.
    await enqueue(phone.memory, addSeat(1, seat(23), { name: '\u{405}\u{430}m' }), 77);
    const all = await people(phone);
    expect(all.find(({ id }) => id === seat(21))).toMatchObject({ added: op.created_at });
    expect(all.find(({ id }) => id === seat(23))).toMatchObject({ added: 77 });
    expect(all.find(({ id }) => id === seat(22))).not.toHaveProperty('added');
    // The phone may not have so old a change any more.
    await phone.memory.commit({ dropOps: [{ g: G, below: 1_000 }] });
    expect((await people(phone)).find(({ id }) => id === seat(21))).toMatchObject({ added: null });
  });
});

describe('what a group says of its queue', () => {
  it('has the mark of the worst, and how much goes with each change', async () => {
    const phone = await phoneWith(
      createGroup(1, G2),
      addSeat(2, seat(21), { g: G2 }),
      addBill(3, [seat(1), seat(21)], { g: G2 }),
      addSeat(4, seat(22)),
    );
    const read = await readGroup(phone.memory, G2);
    expect(read.mark).toBe('waiting');
    expect([...read.goWith]).toEqual([
      [uuid('op', 1), 2],
      [uuid('op', 2), 1],
      [uuid('op', 3), 0],
    ]);
    await refuse(phone, 2, 'seat_cap');
    expect((await readGroup(phone.memory, G2)).mark).toBe('refused');
    await phone.memory.commit({ outboxDel: [uuid('op', 4)] });
    expect((await readGroup(phone.memory, G)).mark).toBeNull();
  });
});

describe('what is left of a group that is not on the phone', () => {
  const left = async (phone: Phone): Promise<GroupRead['kept']> =>
    (await readGroup(phone.memory, G2)).kept;

  it('is what whoever is here made, with why it was not sent', async () => {
    const phone = await phoneWith();
    const by = { tag: ANA.tag, account: ANA.account, seat: seat(1) };
    const items = [
      queued(addBill(1, undefined, { g: G2 }), 1, { by, reason: 'link_reset' }),
      queued(addBill(2, undefined, { g: G2 }), 2, { by, reason: 'invalid' }),
      queued(addBill(3), 3, { by, reason: 'removed' }),
      // Somebody else's, and nobody's.
      queued(addBill(4, undefined, { g: G2 }), 4, { by: { ...by, account: uuid('account', 9) } }),
      queued(addBill(5, undefined, { g: G2 }), 5, {
        ...{ by: { tag: null, account: null, seat: null }, reason: 'identity' as const },
      }),
    ];
    await phone.memory.commit({ outboxPut: items });
    expect(await left(phone)).toEqual({
      ...{ ids: [uuid('op', 1), uuid('op', 2)], unsure: 0, why: 'link_reset' },
    });
    await phone.memory.commit({ outboxDel: [uuid('op', 1)] });
    expect(await left(phone)).toEqual({ ids: [uuid('op', 2)], unsure: 0, why: null });
  });

  it('says how many may have landed: sent, and never answered', async () => {
    const phone = await phoneWith();
    const by = { tag: ANA.tag, account: ANA.account, seat: seat(1) };
    const bill = (n: number, tries: number, reason: OutboxReason): OutboxItem =>
      queued(addBill(n, undefined, { g: G2 }), n, { by, tries, reason });
    // The server gave its answer to the third, so that did not land.
    const items = [bill(1, 1, 'removed'), bill(2, 0, 'removed'), bill(3, 2, 'seat_cap')];
    await phone.memory.commit({ outboxPut: [...items, bill(4, 1, null)] });
    expect(await left(phone)).toMatchObject({ unsure: 2, why: 'removed' });
  });

  it('counts what a guest made there, who is still a guest elsewhere', async () => {
    const { server, phone } = world();
    server.addName(G, seat(3), 'Bo');
    server.enter(G, `d:${GUEST.tag}`, seat(3));
    phone.session = GUEST;
    await phone.client.sync();
    const by = { tag: GUEST.tag, account: null, seat: seat(7) };
    const op = addBill(1, undefined, { g: G2 });
    await phone.memory.commit({ outboxPut: [queued(op, 1, { by, reason: 'signed_out' })] });
    expect(await left(phone)).toEqual({ ids: [op.id], unsure: 0, why: 'signed_out' });
  });

  it('is told to nobody while nobody is here', async () => {
    const phone = await phoneWith();
    const by = { tag: ANA.tag, account: ANA.account, seat: seat(1) };
    const item = queued(addBill(1, undefined, { g: G2 }), 1, { by, reason: 'removed' });
    // The other was made before the phone knew who was using it.
    const early = queued(addBill(2, undefined, { g: G2 }), 2, {
      by: { tag: null, account: null, seat: null },
    });
    await phone.memory.commit({ outboxPut: [item, early], meta: { identity: null } });
    expect(await left(phone)).toEqual({ ids: [], unsure: 0, why: null });
  });
});

describe('the first currency of a new group', () => {
  it('is that of the account, if the app knows it', () => {
    expect(currencyOf({ currency: 'EUR' })).toBe('EUR');
    expect(currencyOf({ currency: 'XQZ' })).toBe('USD');
    expect(currencyOf(null)).toBe('USD');
  });
});

describe('the words of a refusal', () => {
  it('are others for a guest where only an account can go on', () => {
    expect(refusalKey('seat_cap', false)).toBe('groups.refused.seat_cap_guest');
    expect(refusalKey('seat_cap', true)).toBe('groups.refused.seat_cap');
    for (const account of [true, false]) {
      expect(refusalKey('currency_cap', account)).toBe('groups.refused.currency_cap');
      expect(refusalKey('name_invalid', account)).toBe('groups.refused.name_invalid');
      expect(refusalKey('group_deleted', account)).toBe('groups.refused.group_deleted');
      expect(refusalKey('invalid', account)).toBe('groups.refused.general');
    }
  });

  it('say of each way that a group left something of its own', () => {
    const ways: GoneReason[] = ['purged', 'signed_out', 'link_reset', 'claimed', 'removed'];
    expect(new Set([...ways, 'unknown' as const].map(goneKey)).size).toBe(6);
  });
});
