import type { SimPhone, World } from '@pitchkin/testkit/sync-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../../src/deps';
import type { SimServer } from '../server';
import {
  end,
  idsIn,
  join,
  letIn,
  pagesIn,
  party,
  placeOn,
  queueBill,
  resultsOf,
  round,
  rounds,
  signIn,
  stage,
  step,
  syncsIn,
} from './cast';

const HOUR = 3_600_000;

afterEach(() => overrideDeps(null));

/** Ana's trip with Bo as a guest, both up to date, and one more bill of hers that he has not seen. */
async function opening() {
  const w = await stage(4);
  const [ana, bo, cy] = [w.phone(0), w.phone(1), w.phone(3)];
  await signIn(w, ana);
  const trip = await party(w, ana, 2);
  await letIn(w, bo, trip, 1);
  await queueBill(w, ana, trip);
  await rounds(w, ana, bo);
  const news = await queueBill(w, ana, trip);
  await rounds(w, ana);
  return { w, ana, bo, cy, trip, news };
}

/** Everything a phone has but what it knows about its app and the server. */
async function copyOf(phone: SimPhone, g: string) {
  const { memory } = phone;
  return [
    await memory.groups(),
    await memory.seats(g),
    await memory.entities(g),
    await memory.ops(g, { limit: 1_000 }),
    await memory.outbox(),
  ];
}

/** Has a phone hear that its app is too old, and checks that this is all that changes on it. */
async function checkTooOld(w: World, phone: SimPhone, g: string) {
  const before = await copyOf(phone, g);
  const { talk, rounds: ends } = await round(w, phone);
  expect(ends).toMatchObject([{ status: 'refresh', newOps: 0, gone: [] }]);
  expect(await copyOf(phone, g)).toEqual(before);
  const { refresh, config } = await phone.memory.meta();
  expect(refresh).toMatchObject({ version: '1.0.0' });
  expect(config).toEqual(syncsIn(talk)[0]?.reply.config);
  // It does not ask again until an hour is over, and then hears the same.
  const again = await step(w, () => phone.sync());
  expect([again.value.status, again.talk]).toEqual(['refresh', []]);
  w.clock.advance(HOUR);
  const later = await round(w, phone);
  expect([later.rounds[0]?.status, later.talk.length]).toEqual(['refresh', 1]);
  expect(await copyOf(phone, g)).toEqual(before);
  return talk;
}

describe('SY11: an app that is too old', () => {
  it('stops at the least version that the server asks for, and goes on once it is newer', async () => {
    const { w, ana, bo, trip, news } = await opening();
    const { g } = trip;
    const bill = await queueBill(w, bo, trip);
    (w.server as SimServer).require('1.1.0');
    const talk = await checkTooOld(w, bo, g);
    // The bill it did not know came with the answer, and it left it there.
    expect(syncsIn(talk)[0]?.reply.ops.map(({ op_id }) => op_id)).toEqual([news.id]);
    expect((await bo.memory.meta()).config?.min_version).toBe('1.1.0');
    expect(await bo.memory.entity(g, news.e)).toBeNull();
    expect(idsIn(w, g)).not.toContain(bill.id);

    // The newer app takes the store as it is: nothing is loaded again, and what waited goes out.
    bo.update('1.1.0');
    const { talk: now, rounds: ends } = await round(w, bo);
    expect(ends).toMatchObject([{ status: 'done' }]);
    expect(pagesIn(now, g)).toEqual([]);
    expect(resultsOf(now, bill.id)).toMatchObject([{ status: 200, rev: 1 }]);
    expect(await bo.memory.entity(g, news.e)).toMatchObject({ rev: 1, state: news.s });
    expect((await bo.memory.meta()).refresh).toBeNull();
    ana.update('1.1.0');
    for (const phone of w.phones) phone.update('1.1.0');
    await end(w);
  });

  it('folds nothing of an answer with an op that it cannot read', async () => {
    const { w, ana, bo, cy, trip, news } = await opening();
    const { g } = trip;
    const write = (version: number) =>
      w.server.ledger.run('UPDATE ops SET schema_v = ?2 WHERE op_id = ?1', news.id, version);
    // A later version of the app wrote it. One before it, which the phone could read, comes with it.
    await write(2);
    const place = await placeOn(bo, g);
    const talk = await checkTooOld(w, bo, g);
    expect(syncsIn(talk)[0]?.reply.ops).toMatchObject([{ op_id: news.id, schema_v: 2 }]);
    expect(await placeOn(bo, g)).toEqual(place);
    expect((await bo.memory.meta()).config).not.toBeNull();

    // Somebody new gets it with the first page of the group, and folds nothing of that either.
    await join(w, cy, trip, 2);
    const { talk: atCy, rounds: ends } = await round(w, cy);
    expect(ends).toMatchObject([{ status: 'refresh', newOps: 0 }]);
    expect(pagesIn(atCy, g).flatMap(({ ops }) => ops.map(({ op_id }) => op_id))).toContain(news.id);
    expect(await cy.memory.entities(g)).toEqual([]);
    expect(await cy.memory.group(g)).toMatchObject({ loading: '', cursor: 0, group: null });

    // Once it can be read, all of them have it.
    await write(1);
    for (const phone of [bo, cy]) phone.update('1.1.0');
    await rounds(w, ana, bo, cy);
    for (const phone of [bo, cy])
      expect(await phone.memory.entity(g, news.e)).toMatchObject({ rev: 1, state: news.s });
    await end(w);
  });
});
