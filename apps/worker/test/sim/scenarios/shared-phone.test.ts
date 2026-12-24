import { StageLock, type SimPhone } from '@pitchkin/testkit/sync-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { viewGroups } from '../../../../web/src/lib/sync/view';
import { overrideDeps } from '../../../src/deps';
import {
  end,
  idsIn,
  letIn,
  logOf,
  pagesIn,
  party,
  placeOn,
  queueBill,
  resultsOf,
  round,
  rounds,
  seatOn,
  sendsIn,
  signIn,
  stage,
  step,
  type Step,
} from './cast';

const MINUTE = 60_000;

afterEach(() => overrideDeps(null));

/** The groups that the screen of a phone shows, by name order of their ids. */
const shownOn = async (phone: SimPhone) =>
  (await viewGroups(phone.memory)).map(({ id }) => id).toSorted();

/** The answers that a session is over. */
const refusals = ({ talk }: Step<unknown>) =>
  talk.filter(({ status }) => status === 401).map(({ reply }) => (reply as { code: string }).code);

describe('a phone that two people use', () => {
  it.each([
    ['before the round starts', false],
    ['between the first answer and the request with the bill', true],
  ])('a guest’s bill is not sent for the account that came %s', async (_what, isAmidst) => {
    let onArrival = (): void => undefined;
    const w = await stage(5, {
      arrives: ({ path }) => {
        if (path === '/api/sync') onArrival();
        return Promise.resolve();
      },
    });
    const [ana, bo, dee, spare] = [w.phone(0), w.phone(1), w.phone(2), w.phone(4)];
    await signIn(w, ana);
    await signIn(w, dee);
    // Dee has a trip, in which Bo is a guest, and a home. Bo is a guest in Ana's camp as well.
    const [trip, home, camp] = [
      await party(w, dee, 1),
      await party(w, dee, 1),
      await party(w, ana, 1),
    ];
    await letIn(w, bo, trip, 1);
    await letIn(w, bo, camp, 1);
    await queueBill(w, dee, trip);
    await rounds(w, dee, bo);
    expect(await shownOn(bo)).toEqual([trip.g, camp.g].toSorted());
    w.net.offline(bo.name);
    const bill = await queueBill(w, bo, trip);
    expect((await round(w, bo)).rounds).toMatchObject([{ status: 'offline' }]);
    w.net.offline(bo.name, false);

    // Dee signs in on that phone, in another app or window, so the first one knows nothing of it.
    await signIn(w, spare, dee.name);
    const swap = (): void => void (bo.jar.cookie = spare.jar.cookie);
    if (isAmidst) onArrival = swap;
    else swap();
    const { talk, rounds: ends } = await round(w, bo);
    onArrival = () => undefined;
    expect(ends).toMatchObject([{ status: 'done', discarded: 1 }]);
    // Where the bill was on its way already, the server saw it under Dee's session and left it.
    const sends = sendsIn(talk);
    expect(sends.map(({ sync }) => [sync.account, sync.ops.map(({ id }) => id)])).toEqual(
      isAmidst ? [[null, [bill.id]]] : [],
    );
    expect(resultsOf(talk, bill.id).filter(({ status }) => status === 200)).toEqual([]);
    expect(idsIn(w, trip.g)).not.toContain(bill.id);
    expect(await bo.memory.outbox()).toEqual([]);
    expect(await bo.memory.meta()).toMatchObject({
      discarded: 1,
      identity: { account: w.accounts.get(dee.name) },
    });

    // The phone is Dee's now: her two groups under her name, and nothing of the camp or of the bill.
    expect(await shownOn(bo)).toEqual([trip.g, home.g].toSorted());
    expect(await seatOn(bo, trip.g)).toBe(trip.seats[0]);
    expect(await bo.memory.entities(trip.g)).toHaveLength(1);
    for (const gone of [w.words.get(camp.g) ?? '', camp.g, bill.id, (bill.s as { d: string }).d])
      expect(bo.memory.dump()).not.toContain(gone);
    await rounds(w, ana, dee, spare);
    await end(w);
    expect(idsIn(w, trip.g)).not.toContain(bill.id);
  });

  it.each([
    ['at once', false],
    ['after a round that finds the old session over', true],
  ])('a guest whose sign-in goes unheard and who signs in again %s', async (_what, isLate) => {
    const w = await stage(2);
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const trip = await party(w, ana, 1);
    const { g } = trip;
    await letIn(w, bo, trip, 1);
    await queueBill(w, ana, trip);
    await rounds(w, ana, bo);
    const bill = await queueBill(w, bo, trip);
    const [device, old] = [bo.device, bo.jar.cookie];

    // The server makes the phone one of the account and gives it a new secret, which never comes.
    w.net.loseNext(bo.name);
    w.since.hasMishap = true;
    const lost = await step(w, () => bo.signIn(bo.name));
    expect(lost.value).toEqual({ kind: 'offline' });
    expect(lost.talk).toMatchObject([{ status: 200, isHeard: false }]);
    expect(bo.jar.cookie).toBe(old);
    expect(await placeOn(bo, g)).toEqual([logOf(w, g).length, 1]);
    if (isLate) {
      // To the server the old secret is over. The copies go, and what was typed stays.
      const asked = await round(w, bo);
      expect(refusals(asked)).toEqual(['signed_out']);
      expect(asked.rounds).toMatchObject([{ status: 'signed_out' }]);
      expect(await bo.memory.groups()).toEqual([]);
      expect(await bo.memory.outbox()).toMatchObject([{ id: bill.id }]);
      expect(sendsIn(asked.talk)).toEqual([]);
    }

    w.clock.advance(5 * MINUTE);
    await signIn(w, bo);
    expect([bo.device === device, bo.jar.cookie === old]).toEqual([true, false]);
    const back = await rounds(w, bo);
    expect(resultsOf(back[0]?.talk ?? [], bill.id)).toMatchObject([{ status: 200, rev: 1 }]);
    expect(await shownOn(bo)).toEqual([g]);
    expect(await seatOn(bo, g)).toBe(trip.seats[1]);
    expect(logOf(w, g).filter(({ op_id }) => op_id === bill.id)).toMatchObject([
      { actor_seat_id: trip.seats[1] },
    ]);
    expect((await bo.memory.meta()).discarded).toBe(0);
    await rounds(w, ana);
    await end(w);
  });

  it('a 401 to a question from before the sign-in takes nothing from who signed in', async () => {
    let onArrival: (() => Promise<unknown>) | null = null;
    const w = await stage(2, {
      arrives: async ({ path }) => {
        const work = onArrival;
        if (path !== '/api/sync' || work === null) return;
        onArrival = null;
        await work();
      },
    });
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const trip = await party(w, ana, 1);
    const { g } = trip;
    await letIn(w, bo, trip, 1);
    await queueBill(w, ana, trip);
    await rounds(w, ana, bo);
    const bill = await queueBill(w, bo, trip);

    // A tab asks with the old secret, in a browser whose tabs share no locks. While the question is under
    // way Bo signs in, so the server has another secret when it comes. The app does not sync in such a
    // browser, and nothing promises that what is typed in doubt is safe there. This shows only that a 401
    // that comes too late does no harm.
    const tab = bo.tab(new StageLock(w.stage));
    onArrival = () => signIn(w, bo);
    w.since.isShared = true;
    const seen = await step(w, () => w.sync(bo, { client: tab }));
    expect(onArrival).toBeNull();
    expect(refusals(seen)).toEqual(['signed_out']);
    // The round begins again as the account, and the copy is the one that was there.
    expect(seen.rounds).toMatchObject([{ status: 'done', discarded: 0 }]);
    expect(pagesIn(seen.talk, g)).toEqual([]);
    expect(await shownOn(bo)).toEqual([g]);
    expect(resultsOf(seen.talk, bill.id)).toMatchObject([{ status: 200 }]);
    expect((await bo.memory.meta()).identity?.account).toBe(w.accounts.get(bo.name));
    await rounds(w, bo, ana);
    await end(w);
  });
});
