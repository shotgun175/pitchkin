import type { AccountEvent, OpRecord } from '@pitchkin/engine';
import { GroupScript, TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { retry } from '../../../src/lib/sync/outbox';
import {
  EMPTY_META,
  type LocalStore,
  type OutboxItem,
  type SyncMeta,
} from '../../../src/lib/sync/types';
import {
  addBill,
  addSeat,
  entity,
  G,
  G2,
  local,
  queued,
  seat,
  seatView,
  TAG,
  uuid,
} from './helpers/make';

/** A new, empty store, and the same store as it is after the app was stopped and started again. */
export type MakeStore = () => Promise<{ store: LocalStore; reopen: () => Promise<LocalStore> }>;

/** A log of one group with a person, a bill that was changed twice, and a renamed person. */
function log(g: string): readonly OpRecord[] {
  const script = new GroupScript(g);
  script.createGroup();
  script.addSeat(seat(1), 'Ana');
  const put = (tot: number): void => {
    const seats = [seat(1)];
    const split = { m: 'equal' as const, in: { seats } };
    script.putBill(uuid('thing', 1), { tot, split, pay: [{ s: seat(1), a: tot }] });
  };
  put(100);
  put(200);
  script.renameSeat(seat(1), 'Bruno');
  put(300);
  return script.ops;
}

/** The settings of a phone in use. */
const META: SyncMeta = {
  identity: { tag: TAG, account: uuid('account', 1) },
  accountSeq: 4,
  accountRev: 2,
  config: {
    vapid: { key: 'key', fp: 'fingerprint' },
    push: { fp: 'fingerprint', subscribed: false, ep: null },
    min_version: '0.0.0',
    notices: [],
  },
  set: null,
  nextAt: TEST_EPOCH,
  backoff: 3,
  refresh: { version: '1.0.0', at: TEST_EPOCH },
  discarded: 2,
  wiped: true,
  asked: true,
  listed: true,
};

/** The seqs of ops. */
const seqs = (ops: readonly OpRecord[]): number[] => ops.map(({ seq }) => seq);

/** What every store behind the port must do. Each test runs on a store of its own. */
export function storeContract(makeStore: MakeStore): void {
  /** A store that holds two groups with a name, three things and a log each, a queue and settings. */
  async function filled(): Promise<Awaited<ReturnType<MakeStore>>> {
    const made = await makeStore();
    for (const g of [G, G2])
      await made.store.commit({
        groups: [local(g, { cursor: 6 })],
        seats: [{ g, rows: [seatView(seat(1)), seatView(seat(2))] }],
        entities: [1, 3, 5].map((n) => entity(uuid('thing', n), g)),
        ops: [...log(g)],
      });
    await made.store.commit({
      outboxPut: [
        queued(addSeat(1, seat(3)), 1),
        queued(addBill(2, undefined, { g: G2 }), 2),
        queued(addBill(3), 3),
      ],
      events: [{ seq: 1, kind: 'device.signin', payload: null, at: TEST_EPOCH }],
      meta: META,
    });
    return made;
  }

  describe('a store of the phone', () => {
    it('is empty at first', async () => {
      const { store } = await makeStore();
      expect(await store.meta()).toEqual(EMPTY_META);
      expect(await store.groups()).toEqual([]);
      expect(await store.group(G)).toBeNull();
      expect(await store.seats(G)).toEqual([]);
      expect(await store.entity(G, uuid('thing', 1))).toBeNull();
      expect(await store.entities(G)).toEqual([]);
      expect(await store.ops(G, { limit: 10 })).toEqual([]);
      expect(await store.opsOf(G, uuid('thing', 1))).toEqual([]);
      expect(await store.outbox()).toEqual([]);
      expect(await store.events({ limit: 10 })).toEqual([]);
    });

    it('gives the newest events of the account first, and not all of them', async () => {
      const { store } = await filled();
      const event = (seq: number): AccountEvent => ({
        ...{ seq, kind: 'device.signin', payload: { l: 'Safari on iPhone' }, at: TEST_EPOCH },
      });
      await store.commit({ events: [event(10), event(2), event(9)] });
      expect(await store.events({ limit: 3 })).toEqual([event(10), event(9), event(2)]);
      expect(await store.events({ limit: 9 })).toHaveLength(4);
    });

    it('gives back what was put, also after a restart', async () => {
      const { store, reopen } = await filled();
      for (const s of [store, await reopen()]) {
        expect(await s.meta()).toEqual(META);
        expect((await s.groups()).map(({ id }) => id).sort()).toEqual([G, G2]);
        expect(await s.group(G)).toEqual(local(G, { cursor: 6 }));
        expect(await s.seats(G2)).toEqual([seatView(seat(1)), seatView(seat(2))]);
        expect(await s.entity(G, uuid('thing', 3))).toEqual(entity(uuid('thing', 3)));
        expect(await s.entities(G2)).toHaveLength(3);
        expect(await s.opsOf(G, seat(1))).toEqual(
          log(G).filter(({ entity_id }) => entity_id === seat(1)),
        );
        expect((await s.outbox()).map(({ n }) => n)).toEqual([1, 2, 3]);
      }
    });

    it('keeps the redactions of a group and a load that has only begun', async () => {
      const { store, reopen } = await makeStore();
      const r = { e: seat(1), ek: 'seat' as const, seqs: [2, 3], set: { name: 'Former member' } };
      const group = local(G, {
        loading: '',
        redactions: [
          { seq: 4, r },
          { seq: 9, r: { ...r, unset: ['hh'] } },
        ],
      });
      await store.commit({ groups: [group] });
      expect(await store.group(G)).toEqual(group);
      expect(await (await reopen()).group(G)).toEqual(group);
    });

    it('gives the newest ops first, below a seq and as many as asked for', async () => {
      const { store } = await makeStore();
      const ops = log(G);
      // Put in another order, and one of them twice.
      await store.commit({ ops: [3, 0, 5, 1, 4, 2, 3].map((at) => ops[at] as OpRecord) });
      await store.commit({ ops: [...log(G2)] });
      expect(await store.ops(G, { limit: 100 })).toEqual([...ops].reverse());
      expect(seqs(await store.ops(G, { limit: 2 }))).toEqual([6, 5]);
      expect(seqs(await store.ops(G, { before: 5, limit: 3 }))).toEqual([4, 3, 2]);
      expect(await store.ops(G, { before: 1, limit: 3 })).toEqual([]);
      expect(seqs(await store.opsOf(G, uuid('thing', 1)))).toEqual([3, 4, 6]);
    });

    it('keeps a doubt about who made a change, and loses it only with the change', async () => {
      const { store, reopen } = await makeStore();
      const doubted = queued(addBill(1), 1, { doubt: true, tries: 2 });
      await store.commit({ outboxPut: [doubted, queued(addBill(2), 2)] });
      expect(await store.outbox()).toEqual([doubted, queued(addBill(2), 2)]);
      const again = await reopen();
      expect(await again.outbox()).toEqual([doubted, queued(addBill(2), 2)]);
      // What comes in its place says so itself, or there is no doubt any more.
      await again.commit({ outboxPut: [queued(addBill(1), 1, { tries: 2 })] });
      expect(Object.keys((await again.outbox())[0] ?? {})).not.toContain('doubt');
    });

    it('lets a refused change wait again without what was wrong with it', async () => {
      const { store } = await makeStore();
      const issues = [{ path: ['s'], code: 'invalid' }] as unknown as OutboxItem['issues'];
      const refused = queued(addBill(1), 1, { reason: 'seat_cap', doubt: true });
      await store.commit({
        meta: { identity: { tag: TAG, account: refused.by.account } },
        outboxPut: [{ ...refused, ...(issues ? { issues } : {}) }],
      });
      expect(await retry(store, refused.id)).toBe(true);
      expect(await store.outbox()).toEqual([{ ...refused, reason: null }]);
      expect(Object.keys((await store.outbox())[0] ?? {})).not.toContain('issues');
      expect(await retry(store, uuid('op', 9))).toBe(false);
    });

    it('lets a refused change be while nobody is here, whose it could be', async () => {
      const { store } = await makeStore();
      const refused = queued(addBill(1), 1, { reason: 'seat_cap' });
      await store.commit({ outboxPut: [refused] });
      expect(await retry(store, refused.id)).toBe(false);
      expect(await store.outbox()).toEqual([refused]);
    });

    it('gives the queue in its order, and never takes one place twice', async () => {
      const { store } = await makeStore();
      const [a, b, c] = [addBill(1), addBill(2), addBill(3)];
      await store.commit({ outboxPut: [queued(c, 10), queued(a, 2), queued(b, 9)] });
      expect((await store.outbox()).map(({ n }) => n)).toEqual([2, 9, 10]);
      await expect(store.commit({ outboxPut: [queued(addBill(4), 9)] })).rejects.toThrow();
      expect((await store.outbox()).map(({ id }) => id)).toEqual([a.id, b.id, c.id]);
      await store.commit({ outboxPut: [queued(b, 9, { reason: 'invalid' })], outboxDel: [a.id] });
      expect((await store.outbox()).map(({ n, reason }) => [n, reason])).toEqual([
        [9, 'invalid'],
        [10, null],
      ]);
    });

    it('takes the names of a commit in place of the ones the group had', async () => {
      const { store } = await filled();
      await store.commit({ seats: [{ g: G, rows: [seatView(seat(2), { name: 'Dario' })] }] });
      expect(await store.seats(G)).toEqual([seatView(seat(2), { name: 'Dario' })]);
      expect(await store.seats(G2)).toHaveLength(2);
    });

    it('keeps, changes, adds and drops names in one commit', async () => {
      const { store, reopen } = await filled();
      const rows = [seat(1), seat(2), seat(4)].map((id) => seatView(id));
      await store.commit({ seats: [{ g: G, rows }] });
      const next = [seatView(seat(1)), seatView(seat(2), { name: 'Dario' }), seatView(seat(3))];
      await store.commit({ seats: [{ g: G, rows: next }] });
      for (const each of [store, await reopen()]) {
        expect(await each.seats(G)).toEqual(next);
        expect(await each.seats(G2)).toHaveLength(2);
      }
      await store.commit({ seats: [{ g: G, rows: [] }] });
      expect(await store.seats(G)).toEqual([]);
    });

    it('answers copies, and keeps none of what it was given', async () => {
      const { store } = await makeStore();
      const group = local(G);
      await store.commit({ groups: [group] });
      group.cursor = 99;
      const read = await store.group(G);
      (read as { cursor: number }).cursor = 98;
      expect((await store.group(G))?.cursor).toBe(0);
    });

    it('answers every question with copies', async () => {
      const { store } = await filled();
      const questions: (() => Promise<unknown>)[] = [
        () => store.meta(),
        () => store.groups(),
        () => store.group(G),
        () => store.seats(G),
        () => store.entities(G),
        () => store.entity(G, uuid('thing', 1)),
        () => store.ops(G, { limit: 100 }),
        () => store.opsOf(G, seat(1)),
        () => store.outbox(),
      ];
      for (const question of questions) {
        const before = JSON.stringify(await question());
        const answer = (await question()) as object;
        const rows = Array.isArray(answer) ? (answer as object[]) : [answer];
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows)
          for (const key of Object.keys(row)) Reflect.set(row, key, 'changed');
        expect(JSON.stringify(await question())).toBe(before);
      }
    });

    it.each([
      ['a middle range', uuid('thing', 1), uuid('thing', 5), [], [1]],
      ['a range that keeps some', uuid('thing', 1), uuid('thing', 5), [5], [1, 5]],
      ['a range open at the start', null, uuid('thing', 3), [], [5]],
      ['a range open at the end', uuid('thing', 1), null, [], [1]],
      ['everything', null, null, [], []],
      ['everything but what is kept', null, null, [3], [3]],
    ])('drops the entities of %s', async (_name, after, upTo, keep, left) => {
      const { store } = await filled();
      const ids = keep.map((n) => uuid('thing', n));
      await store.commit({ dropEntities: [{ g: G, after, upTo, keep: ids }] });
      expect((await store.entities(G)).map(({ id }) => id).sort()).toEqual(
        left.map((n) => uuid('thing', n)),
      );
      expect(await store.entities(G2)).toHaveLength(3);
    });

    it('drops the ops below a seq', async () => {
      const { store } = await filled();
      await store.commit({ dropOps: [{ g: G, below: 4 }] });
      expect(seqs(await store.ops(G, { limit: 100 }))).toEqual([6, 5, 4]);
      expect(await store.ops(G2, { limit: 100 })).toHaveLength(6);
    });

    it('drops a group with all it holds, and its queue only when told to', async () => {
      const { store } = await filled();
      await store.commit({ dropGroups: [{ g: G, keepOutbox: true }] });
      expect((await store.groups()).map(({ id }) => id)).toEqual([G2]);
      expect(await store.seats(G)).toEqual([]);
      expect(await store.entities(G)).toEqual([]);
      expect(await store.ops(G, { limit: 100 })).toEqual([]);
      expect(await store.outbox()).toHaveLength(3);
      expect(await store.seats(G2)).toHaveLength(2);
      await store.commit({ dropGroups: [{ g: G, keepOutbox: false }] });
      expect((await store.outbox()).map(({ g }) => g)).toEqual([G2]);
    });

    it('drops before it puts, so one commit can replace a whole group', async () => {
      const { store } = await filled();
      const kept = entity(uuid('thing', 7));
      const newest = log(G).slice(-1);
      await store.commit({
        dropGroups: [{ g: G, keepOutbox: true }],
        dropEntities: [{ g: G, after: null, upTo: null, keep: [] }],
        dropOps: [{ g: G, below: 1_000 }],
        groups: [local(G, { cursor: 9 })],
        entities: [kept],
        ops: newest,
      });
      expect((await store.group(G))?.cursor).toBe(9);
      expect(await store.entities(G)).toEqual([kept]);
      expect(await store.ops(G, { limit: 100 })).toEqual(newest);
    });

    it('empties everything', async () => {
      const { store, reopen } = await filled();
      await store.commit({ wipe: 'all' });
      for (const s of [store, await reopen()]) {
        expect(await s.meta()).toEqual(EMPTY_META);
        expect(await s.groups()).toEqual([]);
        expect(await s.outbox()).toEqual([]);
        for (const g of [G, G2]) {
          expect(await s.seats(g)).toEqual([]);
          expect(await s.entities(g)).toEqual([]);
          expect(await s.ops(g, { limit: 100 })).toEqual([]);
        }
      }
    });

    it('empties everything but the queue, which still says who made each item', async () => {
      const { store } = await filled();
      const before = await store.outbox();
      await store.commit({ wipe: 'keepOutbox' });
      expect(await store.outbox()).toEqual(before);
      expect(before[0]?.by).toEqual({ tag: TAG, account: uuid('account', 1), seat: seat(1) });
      expect(await store.meta()).toEqual(EMPTY_META);
      expect(await store.groups()).toEqual([]);
      expect(await store.entities(G)).toEqual([]);
      expect(await store.ops(G, { limit: 100 })).toEqual([]);
    });

    it('changes only the settings that are given, and after a wipe in the same commit', async () => {
      const { store } = await filled();
      await store.commit({ meta: { nextAt: 7 } });
      expect(await store.meta()).toEqual({ ...META, nextAt: 7 });
      await store.commit({ wipe: 'keepOutbox', meta: { nextAt: 8 } });
      expect(await store.meta()).toEqual({ ...EMPTY_META, nextAt: 8 });
    });

    it('changes nothing when a part of a commit cannot be stored', async () => {
      const { store, reopen } = await filled();
      const twice = [queued(addBill(8), 8), queued(addBill(9), 8)];
      const bad = {
        wipe: 'all' as const,
        groups: [local(G, { cursor: 77 })],
        outboxPut: twice,
        meta: { nextAt: 9 },
      };
      await expect(store.commit(bad)).rejects.toThrow();
      for (const s of [store, await reopen()]) {
        expect(await s.meta()).toEqual(META);
        expect((await s.group(G))?.cursor).toBe(6);
        expect(await s.outbox()).toHaveLength(3);
        expect(await s.ops(G2, { limit: 100 })).toHaveLength(6);
      }
    });
  });
}
