import type { PhoneOp } from '@pitchkin/engine';
import { doStep, type SimPhone, type World } from '@pitchkin/testkit/sync-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../../src/deps';
import {
  base,
  change,
  editOf,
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
  seenOn,
  send,
  sendsIn,
  signIn,
  stage,
  step,
  syncsIn,
  type Party,
  type Talk,
} from './cast';

afterEach(() => overrideDeps(null));

/** Puts a copy of the database on one of two shelves, in the place of the one that was there. */
const backup = (w: World, b = 0) => step(w, () => doStep(w, { do: 'backup', p: 0, a: 0, b }));

/**
 * Puts the copy of a shelf in the database's place and moves the epochs on, as the owner does by hand.
 * With an odd `a` nobody has compared the groups, so all of them move.
 */
const restore = (w: World, b = 0, a = 0) => step(w, () => doStep(w, { do: 'travel', p: 0, a, b }));

/** The epoch of a group on the server. */
const epochOf = (w: World, g: string) => w.ledger.groups.find(({ id }) => id === g)?.epoch;

/** The entities of some bills. */
const thingsOf = (bills: readonly { e: string }[]) => bills.map(({ e }) => e);

/** Three phones in a trip that has four bills, and in another group that nothing happens in. */
async function opening() {
  const w = await stage(4);
  const [ana, bo, cy] = [w.phone(0), w.phone(1), w.phone(3)];
  await signIn(w, ana);
  const trip = await party(w, ana, 2);
  const quiet = await party(w, ana, 2);
  for (const each of [trip, quiet]) {
    await letIn(w, bo, each, 1);
    await letIn(w, cy, each, 2);
  }
  const bills = [];
  for (let n = 0; n < 4; n += 1) bills.push(await queueBill(w, ana, trip, 1_000 + n));
  await queueBill(w, ana, quiet);
  await rounds(w, ana, bo, cy);
  const [x = '', y = '', z = '', r = ''] = thingsOf(bills);
  return { w, ana, bo, cy, trip, quiet, x, y, z, r };
}

/** The ops of a phone that says three things about three bills, each on what is on its screen now. */
async function threeChanges(w: World, phone: SimPhone, trip: Party, [x, y, z]: string[]) {
  const { g } = trip;
  const [ofY, ofZ] = [await seenOn(phone, g, y ?? ''), await seenOn(phone, g, z ?? '')];
  const { e, b, ep, lastSeq } = ofZ;
  const ops: PhoneOp[] = [
    await editOf(w, phone, trip, x ?? '', 7_777),
    { ...base(w, phone, g), k: 'expense.delete', e: ofY.e, b: ofY.b, ep: ofY.ep },
    { ...base(w, phone, g), k: 'undo', ek: 'expense', e, b, ep, u: lastSeq },
  ];
  return ops;
}

/** Says of each of some ops that it was refused, with nothing between what the phone saw and what is. */
function checkRefused(talk: readonly Talk[], ops: readonly PhoneOp[], now: readonly PhoneOp[]) {
  for (const [n, { id }] of ops.entries())
    expect(resultsOf(talk, id)).toEqual([
      {
        id,
        status: 409,
        code: 'conflict',
        since: [],
        head: expect.objectContaining({ op_id: now[n]?.id, rev: 2 }) as unknown,
      },
    ]);
}

describe('SY7: an older copy of the database comes back', () => {
  it('every phone takes the older ledger, and nothing lands on a revision that was lost', async () => {
    const { w, ana, bo, cy, trip, quiet, x, y, z, r } = await opening();
    const { g } = trip;
    // Cy's change of one bill lands, but its answer does not come.
    const own = await editOf(w, cy, trip, r, 5_000);
    w.net.loseNext(cy.name);
    w.since.hasMishap = true;
    expect((await send(w, cy, own)).value).toEqual({ offline: true });
    await rounds(w, ana);
    const kept = logOf(w, g);
    expect(kept.at(-1)?.op_id).toBe(own.id);
    await backup(w);

    // Bo goes offline and makes a bill. Meanwhile 20 more ops and one more group come.
    w.net.offline(bo.name);
    const waiting = await queueBill(w, bo, trip, 9_000);
    for (const [n, e] of [x, y, z].entries())
      await change(w, ana, await editOf(w, ana, trip, e, 2_000 + n));
    for (let n = 0; n < 17; n += 1) await queueBill(w, ana, trip, 3_000 + n);
    await rounds(w, ana);
    const lost = idsIn(w, g).slice(kept.length);
    expect(lost).toHaveLength(20);
    const later = await party(w, ana, 1);
    await letIn(w, cy, later, 1);
    await rounds(w, cy);
    expect(await placeOn(cy, g)).toEqual([kept.length + 20, 1]);
    // Cy has the lost revisions on the screen, and is about to change three of them.
    const changes = await threeChanges(w, cy, trip, [x, y, z]);
    expect(changes).toMatchObject([
      { b: 2, ep: 1 },
      { b: 2, ep: 1 },
      { b: 2, ep: 1, u: kept.length + 3 },
    ]);

    await restore(w);
    expect(logOf(w, g).map(({ op_id }) => op_id)).toEqual(kept.map(({ op_id }) => op_id));
    expect(w.ledger.groups.map(({ id }) => id).toSorted()).toEqual([g, quiet.g].toSorted());
    const epoch = epochOf(w, g);
    expect([epochOf(w, quiet.g), epoch === 1]).toEqual([1, false]);

    // Ana's phone loads the trip again, loses the new group, and leaves the other one alone.
    const [atAna] = await rounds(w, ana);
    expect(atAna?.rounds).toMatchObject([{ gone: [{ g: later.g, why: 'unknown' }] }]);
    expect(syncsIn(atAna?.talk ?? []).flatMap(({ reply }) => reply.gone)).toEqual([
      { g: later.g, why: 'unknown' },
    ]);
    expect(await placeOn(ana, later.g)).toBeNull();
    expect(await placeOn(ana, g)).toEqual([kept.length, epoch]);
    // She changes the same three bills again, up to the very revisions and seqs that were lost.
    const now = [];
    for (const [n, e] of [x, y, z].entries()) {
      const op = await editOf(w, ana, trip, e, 6_000 + n);
      expect(op).toMatchObject({ b: 1, ep: epoch });
      await change(w, ana, op);
      now.push(op);
    }
    expect(logOf(w, g).slice(-3)).toMatchObject(
      now.map(({ id }, n) => ({ op_id: id, rev: 2, seq: kept.length + 1 + n })),
    );

    // What Cy sends now was made on revisions that are gone, although their numbers fit.
    const atCy: Talk[] = [];
    for (const op of changes) {
      const { value, talk } = await send(w, cy, op);
      expect(value).toMatchObject({ result: { status: 409, code: 'conflict', since: [] } });
      atCy.push(...talk);
    }
    checkRefused(atCy, changes, now);
    expect(idsIn(w, g).slice(kept.length)).toEqual(now.map(({ id }) => id));
    // The change whose answer was lost is in the copy, so sending it again finds it.
    const again = await send(w, cy, own);
    expect(resultsOf(again.talk, own.id)).toEqual([
      { id: own.id, status: 200, seq: kept.length, rev: 2, replay: 1 },
    ]);
    atCy.push(...again.talk, ...(await round(w, cy)).talk);
    expect(syncsIn(atCy).flatMap(({ reply }) => reply.gone)).toContainEqual({
      g: later.g,
      why: 'unknown',
    });
    expect(await placeOn(cy, later.g)).toBeNull();

    // Bo comes back, and the bill that waited since before all this lands once.
    w.net.offline(bo.name, false);
    const atBo = (await rounds(w, bo))[0]?.talk ?? [];
    expect(sendsIn(atBo)).toHaveLength(1);
    expect(resultsOf(atBo, waiting.id)).toMatchObject([{ status: 200, rev: 1 }]);
    expect(await bo.memory.outbox()).toEqual([]);

    // Each phone loaded the trip once, and nothing else.
    for (const talk of [atAna?.talk ?? [], atBo, atCy]) {
      expect(pagesIn(talk, g)).toHaveLength(1);
      expect(pagesIn(talk, quiet.g)).toHaveLength(0);
    }
    await rounds(w, ana, bo, cy);
    const ids = idsIn(w, g);
    expect(ids).toEqual([...kept.map(({ op_id }) => op_id), ...now.map((op) => op.id), waiting.id]);
    expect(ids.filter((id) => lost.includes(id))).toEqual([]);
    for (const phone of [ana, bo, cy]) {
      expect(await placeOn(phone, g)).toEqual([ids.length, epoch]);
      for (const { e, s } of now)
        expect(await phone.memory.entity(g, e)).toMatchObject({ rev: 2, state: s });
      expect(lost.filter((id) => phone.memory.dump().includes(id))).toEqual([]);
    }
    await end(w);
  });

  it('a restore that is undone moves a group whose head did not go back', async () => {
    const { w, ana, bo, cy, trip, quiet } = await opening();
    const { g } = trip;
    await backup(w);
    const lost = await queueBill(w, ana, trip, 9_000);
    await rounds(w, ana, bo, cy);
    const head = logOf(w, g).length;
    await backup(w, 1);
    await restore(w);
    await rounds(w, ana, bo);
    // Ana types the lost bill again. It has the very seq that the lost one had.
    const again = await queueBill(w, ana, trip, 9_000);
    await rounds(w, ana, bo);
    expect(await placeOn(bo, g)).toEqual([head, epochOf(w, g)]);
    const first = epochOf(w, g) ?? 0;

    await restore(w, 1);
    expect(logOf(w, g)).toHaveLength(head);
    expect(epochOf(w, g)).toBeGreaterThan(first);
    expect(epochOf(w, quiet.g)).toBe(1);
    await rounds(w, ana, bo, cy);
    for (const phone of [ana, bo, cy]) {
      expect(await phone.memory.entity(g, lost.e)).toMatchObject({ rev: 1 });
      expect(await phone.memory.entity(g, again.e)).toBeNull();
    }
    await end(w);
  });

  it('every group is loaded again when nobody has compared the copies', async () => {
    const { w, ana, bo, cy, trip, quiet } = await opening();
    await backup(w);
    await restore(w, 0, 1);
    const talk = (await rounds(w, ana, bo, cy)).flatMap((each) => each.talk);
    for (const { g } of [trip, quiet]) {
      expect(epochOf(w, g)).toBeGreaterThan(1);
      expect(pagesIn(talk, g)).toHaveLength(3);
    }
    await end(w);
  });

  it('the same copy a second time leaves no group at an epoch that a phone still holds', async () => {
    const { w, ana, bo, cy, trip, x, y, z } = await opening();
    const { g } = trip;
    const head = logOf(w, g).length;
    await backup(w);
    for (const [n, e] of [x, y, z].entries())
      await change(w, ana, await editOf(w, ana, trip, e, 2_000 + n));
    await rounds(w, cy);
    const changes = await threeChanges(w, cy, trip, [x, y, z]);
    await restore(w);
    const first = epochOf(w, g) ?? 0;
    await rounds(w, ana);
    expect(await placeOn(ana, g)).toEqual([head, first]);

    // Nothing is written, and the copy, in which the group is at its first epoch, comes back once more.
    await restore(w);
    expect(logOf(w, g)).toHaveLength(head);
    expect(epochOf(w, g)).toBe(first);
    expect(await placeOn(cy, g)).toEqual([head + 3, 1]);
    const [atAna] = await rounds(w, ana);
    expect(pagesIn(atAna?.talk ?? [], g)).toEqual([]);
    const now = [];
    for (const [n, e] of [x, y, z].entries()) {
      const op = await editOf(w, ana, trip, e, 6_000 + n);
      await change(w, ana, op);
      now.push(op);
    }
    const talk: Talk[] = [];
    for (const op of changes) talk.push(...(await send(w, cy, op)).talk);
    checkRefused(talk, changes, now);
    expect(idsIn(w, g).slice(head)).toEqual(now.map(({ id }) => id));
    await rounds(w, bo, cy);
    await end(w);
  });
});
