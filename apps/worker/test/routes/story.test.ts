import { newEntityId } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import fc from 'fast-check';
import { expect, inject, it } from 'vitest';
import { apply, person, stored, visitor, type Who } from '../helpers/apply';
import { adds, creates, seatNo } from '../helpers/plan';
import { checkResults, checkRows, foldOf, requestOf, storyArb } from '../helpers/story';
import { makeGrant } from '../helpers/world';

const rng = seededRng(21);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);

it('any requests of several people leave rows that are the fold of the log', async () => {
  const [ana, bo] = [await person('Ana'), await person('Bo')];
  // Bo has an account and is a guest in the group all the same.
  const people: Who[] = [ana, bo, await visitor(), await visitor()];
  const seen: Record<string, number> = {};

  await fc.assert(
    fc.asyncProperty(storyArb, async (story) => {
      const g = newId();
      const cast = {
        g,
        bills: Array.from({ length: 5 }, newId),
        comments: Array.from({ length: 5 }, newId),
      };
      const first = { ...creates(g), id: newId() };
      await apply(ana, [first, ...[1, 2, 3].map((n) => adds(seatNo(n), `Name ${n}`, { g }))]);
      const seats = [null, seatNo(1), seatNo(2), seatNo(1)];
      for (const [i, seat] of seats.entries())
        if (seat !== null) await makeGrant((people[i] as Who).device, g, seat);
      let { ops: log } = await stored(g);
      for (const steps of story) {
        const who = steps[0]?.who ?? 0;
        const before = log.length;
        const ops = requestOf(cast, foldOf(g, log), log, steps);
        const { results, errors } = await apply(people[who] as Who, ops);
        expect(errors).toEqual([]);
        ({ ops: log } = await stored(g));
        checkResults(results, log);
        // Every new op says who made it, whoever sent it.
        for (const each of log.slice(before))
          expect([each.actor_seat_id, each.actor_kind]).toEqual([
            seats[who] ?? seatNo(0),
            who === 0 ? 'account' : 'guest',
          ]);
        for (const [i, result] of results.entries()) {
          const what = `${ops[i]?.k} ${'reason' in result ? result.reason : result.status}`;
          seen[what] = (seen[what] ?? 0) + 1;
        }
        // What landed is a replay when it comes again, and changes nothing.
        const done = results.filter(({ status }) => status === 200);
        const ids = new Set(done.map(({ id }) => id));
        const again = await apply(
          people[who] as Who,
          ops.filter(({ id }) => ids.has(id)),
        );
        expect(again.results).toEqual(done.map((result) => ({ ...result, replay: 1 })));
      }
      const rows = await stored(g);
      expect(rows.ops).toEqual(log);
      checkRows(rows);
    }),
    { numRuns: inject('fcRuns'), seed: inject('fcSeed') },
  );
  // The stories reach what they are for.
  for (const what of [
    'expense.put 200',
    'expense.put 409',
    'expense.put target_missing',
    'expense.put seat_unknown',
    'expense.put group_deleted',
    'expense.delete 200',
    'comment.add 200',
    'comment.delete 200',
    'seat.add 200',
    'seat.add id_taken',
    'group.delete 200',
    'group.restore 200',
    'seat.set 200',
    'seat.set 403',
    'seat.set 409',
    'group.set 200',
    'group.set 409',
    'undo 200',
    'undo 409',
    'undo not_undoable',
    'version.restore 200',
    'version.restore invalid',
  ])
    expect(seen[what] ?? 0, what).toBeGreaterThan(0);
}, 120_000);
