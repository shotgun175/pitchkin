import { afterEach, expect, it } from 'vitest';
import { overrideDeps } from '../../../src/deps';
import {
  end,
  letIn,
  logOf,
  party,
  queueBill,
  resultsOf,
  round,
  rounds,
  sendsIn,
  signIn,
  stage,
  type BillOp,
} from './cast';

/** The weight that this server takes in one request. A bill without lines weighs 1. */
const ALLOWED = 10;

afterEach(() => overrideDeps(null));

it('SY5: 50 bills of 12 people from a weekend offline go out in pages, in order and once', async () => {
  const w = await stage(2, { limits: { weight: ALLOWED as 5_000 } });
  const [ana, bo] = [w.phone(0), w.phone(1)];
  await signIn(w, ana);
  const trip = await party(w, ana, 11);
  await letIn(w, bo, trip, 1);
  expect(trip.seats).toHaveLength(12);
  const before = logOf(w, trip.g).length;

  w.net.offline(bo.name);
  const bills: BillOp[] = [];
  for (let n = 0; n < 50; n += 1) bills.push(await queueBill(w, bo, trip, 1_200 + n));
  expect((await round(w, bo)).rounds).toMatchObject([{ status: 'offline' }]);
  expect(logOf(w, trip.g)).toHaveLength(before);

  w.net.offline(bo.name, false);
  const { talk, rounds: ends } = await round(w, bo);
  expect(ends).toMatchObject([{ status: 'done', newOps: 50 }]);
  const sends = sendsIn(talk);
  expect(sends.map(({ status, sync }) => [status, sync.ops.length])).toEqual([
    [413, 50],
    ...Array.from({ length: 5 }, () => [200, ALLOWED]),
  ]);
  expect(sends[0]?.reply).toMatchObject({
    code: 'too_heavy',
    details: { weight: 50, allowed: ALLOWED },
  });
  const landed = bills.map(({ id }) => resultsOf(talk, id));
  expect(landed).toEqual(
    bills.map(({ id }, n) => [{ id, status: 200, seq: before + 1 + n, rev: 1 }]),
  );
  expect(await bo.memory.outbox()).toEqual([]);

  await rounds(w, ana);
  const added = logOf(w, trip.g).slice(before);
  expect(added.map(({ op_id, state }) => [op_id, state])).toEqual(
    bills.map(({ id, s }) => [id, s]),
  );
  for (const phone of [ana, bo]) expect(await phone.memory.entities(trip.g)).toHaveLength(50);
  await end(w);
});

it('a phone that counts the names otherwise than the server sends less until it fits, and loses nothing', async () => {
  // 50 bills of 12 people, 32 names each: below what the phone keeps to, and six times what this server takes.
  const most = 266;
  const w = await stage(1, { limits: { seats: most as 2_500 } });
  const ana = w.phone(0);
  await signIn(w, ana);
  const trip = await party(w, ana, 11);
  const before = logOf(w, trip.g).length;

  w.net.offline(ana.name);
  const bills: BillOp[] = [];
  for (let n = 0; n < 50; n += 1) bills.push(await queueBill(w, ana, trip, 1_200 + n));
  w.net.offline(ana.name, false);
  const { talk, rounds: ends } = await round(w, ana);

  expect(ends).toMatchObject([{ status: 'done', newOps: 50 }]);
  const sends = sendsIn(talk);
  expect(sends[0]?.reply).toMatchObject({ code: 'too_heavy', details: { names: 1_600, most } });
  const [refused, taken] = [413, 200].map((code) => sends.filter(({ status }) => status === code));
  // By halves, and not one bill less each time: a round would be over before it had sent anything.
  expect(refused?.length).toBeLessThanOrEqual(4);
  for (const { sync } of taken ?? []) expect(sync.ops.length * 32).toBeLessThanOrEqual(most);
  const added = logOf(w, trip.g).slice(before);
  expect(added.map(({ op_id }) => op_id)).toEqual(bills.map(({ id }) => id));
  expect(await ana.memory.outbox()).toEqual([]);
  await end(w);
});
