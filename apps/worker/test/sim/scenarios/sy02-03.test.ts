import type { OpResult } from '@pitchkin/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { findOwnOp } from '../../../../web/src/lib/sync/settle';
import { overrideDeps } from '../../../src/deps';
import {
  change,
  editOf,
  end,
  idsIn,
  letIn,
  logOf,
  party,
  queueBill,
  resultsOf,
  round,
  rounds,
  send,
  sendsIn,
  signIn,
  stage,
} from './cast';

afterEach(() => overrideDeps(null));

describe('an answer that is lost', () => {
  it('SY2: a bill that landed unheard is sent again and lands no second time', async () => {
    const w = await stage(2);
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const trip = await party(w, ana, 1);
    await letIn(w, bo, trip, 1);
    const { id, e } = await queueBill(w, ana, trip);

    // The server takes the bill. Its answer is lost, and so is the one to the question after it.
    w.net.loseNext(ana.name);
    w.net.loseNext(ana.name);
    w.since.hasMishap = true;
    const first = await round(w, ana);
    expect(first.rounds).toMatchObject([{ status: 'offline' }]);
    expect(sendsIn(first.talk)).toMatchObject([{ status: 200, isHeard: false }]);
    const [landed] = resultsOf(first.talk, id) as [Extract<OpResult, { status: 200 }>];
    expect(landed).toEqual({ id, status: 200, seq: logOf(w, trip.g).length, rev: 1 });
    expect(await ana.memory.outbox()).toMatchObject([{ id, tries: 1, reason: null }]);

    const { talk, rounds: ends } = await round(w, ana);
    expect(ends).toMatchObject([{ status: 'done', discarded: 0 }]);
    expect(sendsIn(talk)).toMatchObject([{ sync: { ops: [{ id }] }, isHeard: true }]);
    expect(resultsOf(talk, id)).toEqual([{ ...landed, replay: 1 }]);
    expect(await ana.memory.outbox()).toEqual([]);
    expect(idsIn(w, trip.g).filter((each) => each === id)).toHaveLength(1);
    expect(w.books.get(trip.g)?.things.get(e)).toHaveLength(1);
    expect(await ana.memory.entity(trip.g, e)).toMatchObject({ rev: 1, lastSeq: landed.seq });
    await rounds(w, bo);
    await end(w);
  });

  it('SY2: a guest, whose phone asks before it sends, finds the bill in the answer', async () => {
    const w = await stage(2);
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const trip = await party(w, ana, 1);
    await letIn(w, bo, trip, 1);
    const { id, e } = await queueBill(w, bo, trip);
    w.net.calmNext(bo.name);
    w.net.loseNext(bo.name);
    w.net.loseNext(bo.name);
    w.since.hasMishap = true;
    const first = await round(w, bo);
    expect(first.rounds).toMatchObject([{ status: 'offline' }]);
    expect(resultsOf(first.talk, id)).toMatchObject([{ status: 200, rev: 1 }]);
    expect(await bo.memory.outbox()).toMatchObject([{ id, tries: 1 }]);

    const { talk, rounds: ends } = await round(w, bo);
    expect(ends).toMatchObject([{ status: 'done', newOps: 1 }]);
    expect(sendsIn(talk)).toEqual([]);
    expect(await bo.memory.outbox()).toEqual([]);
    expect(await bo.memory.entity(trip.g, e)).toMatchObject({ rev: 1 });
    expect(idsIn(w, trip.g).filter((each) => each === id)).toHaveLength(1);
    await end(w);
  });

  // The answer to a conflict holds 100 changes at most, and the phone's own is the first of them.
  it.each([
    ['one change', 1, 0],
    ['120 changes', 120, 1],
  ])(
    'SY3: a change that landed unheard is found under %s of somebody else',
    { timeout: 60_000 },
    async (_what, later, isCut) => {
      const w = await stage(2);
      const [ana, bo] = [w.phone(0), w.phone(1)];
      await signIn(w, ana);
      const trip = await party(w, ana, 1);
      await letIn(w, bo, trip, 1);
      const { e, g } = await queueBill(w, ana, trip);
      await rounds(w, ana, bo);

      const op = await editOf(w, bo, trip, e, 2_000);
      w.net.loseNext(bo.name);
      w.since.hasMishap = true;
      const lost = await send(w, bo, op);
      expect(lost.value).toEqual({ offline: true });
      expect(resultsOf(lost.talk, op.id)).toMatchObject([{ status: 200, rev: 2 }]);
      expect(await bo.memory.entity(g, e)).toMatchObject({ rev: 1 });
      const { seq } = w.landed.get(op.id) as { seq: number };

      await rounds(w, ana);
      for (let n = 1; n <= later; n += 1)
        await change(w, ana, await editOf(w, ana, trip, e, 2_000 + n));
      const last = logOf(w, g).at(-1);
      expect(last).toMatchObject({ entity_id: e, rev: 2 + later });

      // The person saves once more, which sends the very same change.
      const { talk, value } = await send(w, bo, op);
      const [answer, ...others] = resultsOf(talk, op.id);
      if (answer?.status !== 409 || answer.code !== 'conflict') throw new Error('no conflict');
      expect(others).toEqual([]);
      expect(answer.since[0]).toMatchObject({ op_id: op.id, seq, rev: 2 });
      expect(answer.since).toHaveLength(Math.min(1 + later, 100));
      expect(answer.more ?? 0).toBe(isCut);
      expect(findOwnOp(answer, op.id)).toBe('applied');
      // The app hears the same, or, where the list was cut, the place where its change is.
      expect(value).toEqual({
        result: isCut === 1 ? { id: op.id, status: 200, seq, rev: 2, replay: 1 } : answer,
      });

      // Nothing goes out again, and nothing of the old change is laid over the newer ones.
      expect(sendsIn(talk)).toHaveLength(1);
      expect(sendsIn((await round(w, bo)).talk)).toEqual([]);
      expect(idsIn(w, g).filter((each) => each === op.id)).toHaveLength(1);
      expect(logOf(w, g).at(-1)).toEqual(last);
      for (const phone of [ana, bo])
        expect(await phone.memory.entity(g, e)).toMatchObject({
          rev: 2 + later,
          state: last?.state,
        });
      expect(await bo.memory.opsOf(g, e)).toHaveLength(2 + later);
      await end(w);
    },
  );
});
