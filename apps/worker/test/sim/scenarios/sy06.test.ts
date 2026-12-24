import { afterEach, expect, it } from 'vitest';
import { overrideDeps } from '../../../src/deps';
import {
  atOnce,
  end,
  idsIn,
  letIn,
  noted,
  party,
  queueBill,
  rounds,
  sendsIn,
  signIn,
  stage,
  step,
  type Attempt,
} from './cast';

afterEach(() => overrideDeps(null));

it('SY6: of two tabs of a phone that sync at once one sends, and the other leaves it to that one', async () => {
  const attempts: Attempt[] = [];
  const w = await stage(2, { db: noted(attempts) });
  const [ana, bo] = [w.phone(0), w.phone(1)];
  await signIn(w, ana);
  const trip = await party(w, ana, 1);
  await letIn(w, bo, trip, 1);
  const bills = [];
  for (const tot of [1_000, 2_000, 3_000]) bills.push(await queueBill(w, bo, trip, tot));
  const ids = bills.map(({ id }) => id);
  attempts.length = 0;

  const other = bo.tab();
  const { talk, rounds: ends } = await atOnce(w, [
    () => w.sync(bo),
    () => w.sync(bo, { client: other }),
  ]);
  expect(ends.map(({ status }) => status).sort()).toEqual(['busy', 'done']);
  // Each op left the phone in one request, and the server wrote it once.
  expect(sendsIn(talk).map(({ sync }) => sync.ops.map(({ id }) => id))).toEqual([ids]);
  expect(attempts).toEqual([{ ids, landed: true }]);
  expect(await bo.memory.outbox()).toEqual([]);

  // The tab that was put off finds nothing left to send, and all of it on the phone.
  const later = await step(w, () => w.sync(bo, { client: other }));
  expect(later.rounds).toMatchObject([{ status: 'done' }]);
  expect(sendsIn(later.talk)).toEqual([]);
  await rounds(w, ana);
  for (const id of ids) expect(idsIn(w, trip.g).filter((each) => each === id)).toHaveLength(1);
  for (const phone of [ana, bo])
    expect((await phone.memory.entities(trip.g)).map((row) => row.id).sort()).toEqual(
      bills.map(({ e }) => e).sort(),
    );
  await end(w);
});
