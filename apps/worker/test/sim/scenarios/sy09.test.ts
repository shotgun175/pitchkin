import { claimAs, removeName, type SimPhone, type World } from '@pitchkin/testkit/sync-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { reviewList } from '../../../../web/src/lib/sync/outbox';
import { overrideDeps } from '../../../src/deps';
import {
  base,
  change,
  end,
  idsIn,
  letIn,
  logOf,
  party,
  placeOn,
  queueBill,
  resultsOf,
  round,
  rounds,
  seatOn,
  signIn,
  stage,
  step,
  type BillOp,
  type Party,
} from './cast';

afterEach(() => overrideDeps(null));

/** Ana's trip with Bo and Cy as guests, and her camp, in which Bo is a guest too, with the real limits. */
async function opening() {
  const w = await stage(6, { capScale: 1 });
  const [ana, bo, cy, eve] = [w.phone(0), w.phone(1), w.phone(3), w.phone(5)];
  await signIn(w, ana);
  const [trip, camp] = [await party(w, ana, 3), await party(w, ana, 1)];
  await letIn(w, bo, trip, 1);
  await letIn(w, cy, trip, 2);
  await letIn(w, bo, camp, 1);
  await queueBill(w, ana, trip);
  await queueBill(w, ana, camp);
  await rounds(w, ana, bo, cy);
  return { w, ana, bo, cy, eve, trip, camp };
}

/** Changes the link of a group, and gives the group as it is reached from then on. */
async function relink(w: World, phone: SimPhone, to: Party, k: 'link.reset' | 'link.set') {
  const link = { from: to.link, to: w.newLink() };
  await change(w, phone, { ...base(w, phone, to.g), k, link });
  return { ...to, link: link.to };
}

/** What a phone still has in its queue, and why it waits. */
const queueOf = async (phone: SimPhone) =>
  (await phone.memory.outbox()).map(({ id, reason }) => [id, reason]);

/** How often phones that were not in a group joined it today, by the epoch in which joins are counted. */
async function joinsOf(w: World, g: string): Promise<Record<string, number>> {
  const rows = await w.server.ledger.all<{ bucket: string; n: number }>(
    "SELECT bucket, n FROM counters WHERE bucket LIKE 'join:' || ?1 || ':%'",
    g,
  );
  return Object.fromEntries(rows.map(({ bucket, n }) => [bucket.split(':')[2], n]));
}

/** Checks that a phone lost one group and nothing else, and that its bill for that group waits. */
async function checkOut(w: World, phone: SimPhone, lost: Party, kept: Party, bills: BillOp[]) {
  const [there, camp] = bills as [BillOp, BillOp];
  const before = await placeOn(phone, kept.g);
  const { talk, rounds: ends } = await round(w, phone);
  const why = ends[0]?.gone[0]?.why ?? 'unknown';
  // Nobody can say whose that bill is until the group is back, which leaves the round with something.
  expect(ends).toMatchObject([{ status: 'waiting', gone: [{ g: lost.g, why }], discarded: 0 }]);
  expect(await placeOn(phone, lost.g)).toBeNull();
  expect(await phone.memory.entities(lost.g)).toEqual([]);
  expect(await phone.memory.seats(lost.g)).toEqual([]);
  // The bill is there to be read, with the reason, and was not sent.
  expect(await queueOf(phone)).toEqual([[there.id, why]]);
  expect((await reviewList(phone.memory)).nobodys.count).toBe(1);
  expect(resultsOf(talk, there.id)).toEqual([]);
  expect(idsIn(w, lost.g)).not.toContain(there.id);
  // The other group goes on as if nothing had happened, and the bill for it lands.
  expect(resultsOf(talk, camp.id)).toMatchObject([{ status: 200 }]);
  expect(await placeOn(phone, kept.g)).toEqual([(before?.[0] ?? 0) + 1, 1]);
  expect(await phone.memory.entities(kept.g)).toHaveLength(2);
  return why;
}

/** Has a phone type a bill for each of two groups. */
const billsFor = async (w: World, phone: SimPhone, ...groups: Party[]) => {
  const bills = [];
  for (const each of groups) bills.push(await queueBill(w, phone, each));
  return bills;
};

describe('SY9: who may come in changes', () => {
  it('a link that is changed signs nobody out', async () => {
    const { w, ana, bo, cy, eve, trip } = await opening();
    const old = await placeOn(bo, trip.g);
    const now = await relink(w, ana, trip, 'link.set');
    for (const phone of [bo, cy]) {
      const bill = await queueBill(w, phone, trip);
      const [{ talk, rounds: ends } = { talk: [], rounds: [] }] = await rounds(w, phone);
      expect(ends).toMatchObject([{ gone: [], discarded: 0 }]);
      expect(resultsOf(talk, bill.id)).toMatchObject([{ status: 200 }]);
      // They can hand the new link on.
      expect((await phone.memory.group(trip.g))?.member).toMatchObject({ link_secret: now.link });
    }
    expect((await placeOn(bo, trip.g))?.[0]).toBeGreaterThan(old?.[0] ?? 0);
    // The old link lets nobody in any more, and the new one does.
    const late = { group: trip.g, secret: trip.link, seat: trip.seats[3] ?? '' };
    expect((await step(w, () => eve.join(late))).value).toMatchObject({ status: 404 });
    await letIn(w, eve, now, 3);
    await end(w);
  });

  it('a link that is reset signs the guests out, who come back and send what they had', async () => {
    const { w, ana, bo, cy, eve, trip, camp } = await opening();
    const { g } = trip;
    // Strangers used up the joins of the day, so nobody new gets in by this link.
    expect(await joinsOf(w, g)).toEqual({ 0: 2 });
    await w.server.ledger.run("UPDATE counters SET n = 30 WHERE bucket = 'join:' || ?1 || ':0'", g);
    const first = { group: g, secret: trip.link, seat: trip.seats[3] ?? '' };
    expect((await step(w, () => eve.join(first))).value).toMatchObject({
      status: 429,
      code: 'rate_limited',
    });

    // Bo makes his bills before the reset, and Cy one after it, before the phone knows of it.
    const ofBo = await billsFor(w, bo, trip, camp);
    const now = await relink(w, ana, trip, 'link.reset');
    const [ofCy] = (await billsFor(w, cy, trip)) as [BillOp];
    expect(await checkOut(w, bo, trip, camp, ofBo)).toBe('link_reset');
    const { rounds: atCy } = await round(w, cy);
    expect(atCy).toMatchObject([{ status: 'waiting', gone: [{ g, why: 'link_reset' }] }]);
    expect(await queueOf(cy)).toEqual([[ofCy.id, 'link_reset']]);
    expect(idsIn(w, g)).not.toContain(ofCy.id);

    // With the new link both are who they were, and what they typed lands as theirs.
    for (const [phone, name, bill] of [
      [bo, 1, ofBo[0]],
      [cy, 2, ofCy],
    ] as const) {
      await letIn(w, phone, now, name);
      expect(await seatOn(phone, g)).toBe(trip.seats[name]);
      expect(await queueOf(phone)).toEqual([]);
      const landed = logOf(w, g).filter(({ op_id }) => op_id === bill?.id);
      expect(landed).toMatchObject([{ actor_seat_id: trip.seats[name], rev: 1 }]);
    }
    // Neither took one of the joins that the new link has for people who were never here.
    expect(await joinsOf(w, g)).toEqual({ 0: 30 });
    await letIn(w, eve, now, 3);
    expect(await joinsOf(w, g)).toEqual({ 0: 30, 2: 1 });
    await rounds(w, ana);
    expect(await ana.memory.entities(g)).toHaveLength(3);
    await end(w);
  });

  it.each([
    ['signs out who was a guest there', false, 'signed_out'],
    ['leaves the places of its guests', true, 'claimed'],
  ] as const)('a name that is claimed %s', async (_what, isKept, reason) => {
    const { w, ana, bo, cy, trip, camp } = await opening();
    const { g } = trip;
    const seat = trip.seats[1] ?? '';
    const bills = await billsFor(w, bo, trip, camp);
    const account = w.accounts.get(bo.name) ?? '';
    expect((await step(w, () => claimAs(w, g, seat, account, { isKept }))).value).toBe(true);
    expect(await checkOut(w, bo, trip, camp, bills)).toBe(reason);
    const [atCy] = await rounds(w, cy);
    expect(atCy?.rounds).toMatchObject([{ gone: [] }]);

    // It was Bo himself who claimed it. Once he signs in there, his bill goes out after all.
    await signIn(w, bo);
    await rounds(w, bo);
    expect(await seatOn(bo, g)).toBe(seat);
    expect(await queueOf(bo)).toEqual([]);
    expect(idsIn(w, g).filter((id) => id === bills[0]?.id)).toHaveLength(1);
    await rounds(w, ana, cy);
    await end(w);
  });

  it('a name that is removed takes the group from its phone, and the bill stays there to read', async () => {
    const { w, ana, bo, cy, trip, camp } = await opening();
    const bills = await billsFor(w, bo, trip, camp);
    await step(w, () => removeName(w, trip.g, trip.seats[1] ?? ''));
    expect(await checkOut(w, bo, trip, camp, bills)).toBe('removed');
    const [atCy] = await rounds(w, cy);
    expect(atCy?.rounds).toMatchObject([{ gone: [] }]);
    await rounds(w, ana);
    await end(w);
    // Nothing brings it back, and nothing threw it away.
    expect(await queueOf(bo)).toEqual([[bills[0]?.id, 'removed']]);
    expect(idsIn(w, trip.g)).not.toContain(bills[0]?.id);
  });
});
