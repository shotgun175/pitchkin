import { afterEach, expect, it } from 'vitest';
import { findOwnOp } from '../../../../web/src/lib/sync/settle';
import { overrideDeps } from '../../../src/deps';
import {
  atOnce,
  change,
  editOf,
  end,
  letIn,
  noted,
  party,
  queueBill,
  resultsOf,
  rounds,
  seatOn,
  signIn,
  stage,
  type Attempt,
} from './cast';

afterEach(() => overrideDeps(null));

it('SY1: of two changes to one revision of a bill the first wins, and the other person decides', async () => {
  const attempts: Attempt[] = [];
  const w = await stage(2, { db: noted(attempts) });
  const [ana, bo] = [w.phone(0), w.phone(1)];
  await signIn(w, ana);
  const trip = await party(w, ana, 1);
  await letIn(w, bo, trip, 1);
  const { e, g } = await queueBill(w, ana, trip, 1_000);
  await rounds(w, ana);
  for (const tot of [2_000, 3_000]) await change(w, ana, await editOf(w, ana, trip, e, tot));
  await rounds(w, bo);

  // Both have revision 3 on the screen, and both save at the same moment.
  const ops = [await editOf(w, ana, trip, e, 4_000), await editOf(w, bo, trip, e, 5_000)] as const;
  expect(ops.map(({ b }) => b)).toEqual([3, 3]);
  const seats = [await seatOn(ana, g), await seatOn(bo, g)];
  attempts.length = 0;
  const { value, talk } = await atOnce(w, [
    () => w.send(ana, ops[0], seats[0] ?? ''),
    () => w.send(bo, ops[1], seats[1] ?? ''),
  ]);
  const results = value.map((answer) => ('result' in answer ? answer.result : null));
  const won = results.findIndex((result) => result?.status === 200);
  const [winner, loser] = won === 0 ? [ops[0], ops[1]] : [ops[1], ops[0]];
  const lost = results[1 - won];
  expect(results[won]).toMatchObject({ status: 200, rev: 4 });
  if (lost?.status !== 409 || lost.code !== 'conflict') throw new Error('nobody was told');
  // It was a race: both read revision 3 and tried to write 4, and the second was refused and read again.
  expect(attempts).toEqual([
    { ids: [winner.id], landed: true },
    { ids: [loser.id], landed: false },
  ]);
  // The other one sees what is there now and the one change they had not seen.
  expect(lost.since).toHaveLength(1);
  expect(lost.since[0]).toMatchObject({ op_id: winner.id, rev: 4, state: winner.s });
  expect(lost.head).toEqual(lost.since[0]);
  expect(findOwnOp(lost, loser.id)).toBe('conflict');
  expect([resultsOf(talk, winner.id).length, resultsOf(talk, loser.id).length]).toEqual([1, 1]);

  // They keep theirs, on the revision they have now seen.
  const phone = won === 0 ? bo : ana;
  expect(await phone.memory.entity(g, e)).toMatchObject({ rev: 4, state: winner.s });
  const again = { ...(await editOf(w, phone, trip, e, 1)), s: loser.s };
  expect(again.b).toBe(4);
  await change(w, phone, again);
  await rounds(w, ana, bo);

  const chain = w.books.get(g)?.things.get(e) ?? [];
  expect(chain.map(({ rev }) => rev)).toEqual([1, 2, 3, 4, 5]);
  expect(chain.slice(3).map(({ op_id }) => op_id)).toEqual([winner.id, again.id]);
  expect(chain.at(-1)?.state).toEqual(loser.s);
  for (const each of [ana, bo]) {
    expect(await each.memory.entity(g, e)).toMatchObject({ rev: 5, state: loser.s });
    const versions = await each.memory.opsOf(g, e);
    expect(versions.map(({ state }) => state)).toEqual(chain.map(({ state }) => state));
  }
  await end(w);
});
