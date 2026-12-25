import { HOT_STATEMENTS } from '@pitchkin/db';
import type { PhoneOp } from '@pitchkin/engine';
import { purgeFile, purgeGroup, type SimPhone, type World } from '@pitchkin/testkit/sync-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../../src/deps';
import type { Db } from '../../../src/ports/db';
import { dumpAll } from '../../helpers/db';
import {
  base,
  change,
  Cue,
  end,
  letIn,
  logOf,
  party,
  placeOn,
  queueBill,
  resultsOf,
  round,
  rounds,
  seatOn,
  send,
  signIn,
  stage,
  step,
  type Party,
} from './cast';

/** The runs of the job after which a small group has to be gone. */
const RUNS = 20;

afterEach(() => overrideDeps(null));

/** Puts a group away, or brings it back. */
async function move(
  w: World,
  phone: SimPhone,
  { g }: Party,
  k: 'group.delete' | 'group.restore',
): Promise<PhoneOp> {
  const local = await phone.memory.group(g);
  return { ...base(w, phone, g), k, ep: local?.epoch ?? 0, b: local?.groupAt?.rev ?? 0 };
}

/** Ana's trip, deleted 90 days ago, with a bill of hers and two guests, and a camp that stays. */
async function opening(db?: (inner: Db) => Db) {
  const w = await stage(4, db === undefined ? {} : { db });
  const [ana, bo, cy] = [w.phone(0), w.phone(1), w.phone(3)];
  await signIn(w, ana);
  const [trip, camp] = [await party(w, ana, 2), await party(w, ana, 3)];
  for (const each of [trip, camp]) {
    await letIn(w, bo, each, 1);
    await letIn(w, cy, each, 2);
    await queueBill(w, ana, each);
  }
  await rounds(w, ana);
  await change(w, ana, await move(w, ana, trip, 'group.delete'));
  await rounds(w, ana, bo, cy);
  return { w, ana, bo, cy, trip, camp, word: w.words.get(trip.g) ?? '' };
}

/** The row of a group. */
const rowOf = (w: World, g: string) => w.ledger.groups.find(({ id }) => id === g) ?? null;

/** Checks that each phone hears that a group is gone, and holds nothing of it from then on. */
async function checkGone(
  w: World,
  phones: SimPhone[],
  { trip, camp, word }: { trip: Party; camp: Party; word: string },
  why: 'purged' | 'unknown' = 'purged',
) {
  for (const phone of phones) {
    const { talk, rounds: ends } = await round(w, phone);
    expect(ends).toMatchObject([{ status: 'done', gone: [{ g: trip.g, why }] }]);
    expect(JSON.stringify(talk)).not.toContain(word);
    expect(phone.memory.dump()).not.toContain(word);
    // An account is told of it in the list of what happened to it, and that is all it keeps.
    const { events, ...rest } = JSON.parse(phone.memory.dump()) as Record<string, object>;
    expect(JSON.stringify(rest)).not.toContain(trip.g);
    expect(JSON.stringify(events).includes(trip.g)).toBe(phone.start === 'account');
    expect(await placeOn(phone, camp.g)).toEqual([logOf(w, camp.g).length, 1]);
  }
}

describe('SY10: a group comes back at the moment in which it is to be erased', () => {
  it('lives when the restore lands before the first step of the purge', async () => {
    const cue = new Cue();
    const { w, ana, bo, cy, trip } = await opening(cue.db);
    const { g } = trip;
    const seat = await seatOn(bo, g);
    const op = await move(w, bo, trip, 'group.restore');
    // The job has read that the group is due, and is about to mark it. Bo is faster.
    cue.before(HOT_STATEMENTS.startPurge, async () => {
      expect(await w.send(bo, op, seat)).toMatchObject({ result: { status: 200 } });
    });
    w.since.isShared = true;
    await step(w, () => purgeGroup(w, g, 1));
    expect(cue.isOver).toBe(true);
    expect(rowOf(w, g)).toMatchObject({ purging_at: null, deleted_at: null, purge_after: null });
    // Nor does any later run erase it.
    await step(w, () => purgeGroup(w, g, 5));
    expect(rowOf(w, g)).toMatchObject({ purging_at: null, deleted_at: null });
    for (const phone of [ana, bo, cy]) {
      const [seen] = await rounds(w, phone);
      expect(seen?.rounds).toMatchObject([{ gone: [] }]);
      expect((await phone.memory.group(g))?.group).toMatchObject({
        name: expect.anything() as unknown,
      });
      expect((await phone.memory.group(g))?.group).not.toHaveProperty('del');
      expect(await phone.memory.entities(g)).toHaveLength(1);
    }
    await queueBill(w, cy, trip);
    await rounds(w, cy, ana, bo);
    expect(await ana.memory.entities(g)).toHaveLength(2);
    await end(w);
  });

  it('is gone for everybody when the first step of the purge is faster', async () => {
    const cue = new Cue();
    const { w, ana, bo, cy, trip, camp, word } = await opening(cue.db);
    const { g } = trip;
    const op = await move(w, bo, trip, 'group.restore');
    const head = logOf(w, g).length;
    // The Worker has read a group that can come back, and is about to write. The job is faster.
    cue.before(HOT_STATEMENTS.guardHeads, () => purgeGroup(w, g, 1));
    w.since.isShared = true;
    w.since.due.add(g);
    const { value, talk } = await send(w, bo, op);
    expect(cue.isOver).toBe(true);
    expect(value).toEqual({ result: { id: op.id, status: 404, code: 'not_found' } });
    expect(resultsOf(talk, op.id)).toHaveLength(1);
    expect(JSON.stringify(talk)).not.toContain(word);
    // The job has made its first step and no other: all of the group is still there but nobody's.
    expect(rowOf(w, g)).toMatchObject({ head_seq: head });
    expect(rowOf(w, g)?.purging_at).not.toBeNull();
    expect(JSON.stringify(await dumpAll())).toContain(word);
    expect(await placeOn(bo, g)).toBeNull();
    await checkGone(w, [ana, cy], { trip, camp, word });
    expect(bo.memory.dump()).not.toContain(word);

    await step(w, () => purgeGroup(w, g, RUNS));
    expect(rowOf(w, g)).toBeNull();
    expect(JSON.stringify(await dumpAll())).not.toContain(word);
    await end(w);
  });

  it('is gone also when the purge dies after any of its steps', { timeout: 60_000 }, async () => {
    /** After how many of its steps the job dies, and whether it is dead. */
    const plan = { steps: 0, isDead: false };
    const isStep = (sql: string): boolean =>
      sql === HOT_STATEMENTS.guardPurgeStart || sql === HOT_STATEMENTS.guardPurging;
    const dying = (inner: Db): Db => {
      const alive = async <T>(ask: () => Promise<T>): Promise<T> => {
        if (plan.isDead) throw new Error('the job was stopped');
        return ask();
      };
      return {
        ...inner,
        first: (...args) => alive(() => inner.first(...args)),
        all: (...args) => alive(() => inner.all(...args)),
        run: (...args) => alive(() => inner.run(...args)),
        batch: (stmts) =>
          alive(async () => {
            const answers = await inner.batch(stmts);
            if (stmts.some(({ sql }) => isStep(sql))) {
              plan.steps -= 1;
              plan.isDead = plan.steps === 0;
            }
            return answers;
          }),
      };
    };
    let deaths = 0;
    for (let steps = 1; ; steps += 1) {
      Object.assign(plan, { steps: 0, isDead: false });
      const { w, ana, bo, cy, trip, camp, word } = await opening(dying);
      const { g } = trip;
      const op = await move(w, bo, trip, 'group.restore');
      plan.steps = steps;
      for (let run = 0; run < RUNS && !plan.isDead; run += 1)
        await step(w, async () => {
          await purgeGroup(w, g, 1);
          if (plan.isDead) w.server.errors.length = 0;
        });
      if (!plan.isDead) {
        expect(rowOf(w, g)).toBeNull();
        break;
      }
      deaths += 1;
      plan.isDead = false;
      // Whatever is left of the group, it neither comes back nor shows a word of itself.
      const { value, talk } = await send(w, bo, op);
      expect(value).toEqual({ result: { id: op.id, status: 404, code: 'not_found' } });
      expect(JSON.stringify(talk)).not.toContain(word);
      // Once the places are erased as well, nothing is left that says who had one.
      await checkGone(w, [ana, cy], { trip, camp, word }, steps === 1 ? 'purged' : 'unknown');
      expect(bo.memory.dump()).not.toContain(word);
      // The next runs take the job up again, and end it.
      for (let run = 0; run < RUNS && rowOf(w, g) !== null; run += 1)
        await step(w, () => purgeGroup(w, g, 1));
      expect(rowOf(w, g)).toBeNull();
      expect(JSON.stringify(await dumpAll())).not.toContain(word);
      await end(w);
    }
    // To mark it, to empty it, and to take the row itself away.
    expect(deaths).toBeGreaterThanOrEqual(3);
  });

  it('a file that is gone is dropped by every phone, however it hears of that', async () => {
    const { w, ana, bo, cy, camp } = await opening();
    const id = w.newId();
    w.net.offline(bo.name);
    await step(w, () => purgeFile(w, camp.g, id));
    expect(logOf(w, camp.g).at(-1)).toMatchObject({ kind: 'file.purge', state: { id } });
    await rounds(w, ana, cy);
    expect([ana, bo, cy].map((phone) => phone.droppedFiles)).toEqual([[id], [], [id]]);
    w.net.offline(bo.name, false);
    await rounds(w, bo);
    expect(bo.droppedFiles).toEqual([id]);
    // A phone that loads the group finds the event among the latest ops.
    const eve = w.phone(2);
    await signIn(w, eve);
    await letIn(w, eve, camp, 3);
    expect(eve.droppedFiles).toEqual([id]);
    await end(w);
  });
});
