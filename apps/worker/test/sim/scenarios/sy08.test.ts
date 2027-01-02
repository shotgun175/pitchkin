import { newEntityId, type Effect } from '@pitchkin/engine';
import type { SimPhone, World } from '@pitchkin/testkit/sync-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { viewGroup } from '../../../../web/src/lib/sync/view';
import { overrideDeps } from '../../../src/deps';
import {
  base,
  billFor,
  editOf,
  end,
  idsIn,
  join,
  letIn,
  logOf,
  olderIn,
  pagesIn,
  party,
  placeOn,
  pour,
  queueBill,
  round,
  rounds,
  seatOn,
  signIn,
  stage,
  step,
  syncsIn,
  watch,
  type BillOp,
  type Party,
} from './cast';

const DAY = 86_400_000;

afterEach(() => overrideDeps(null));

/** Checks that a phone has every bill of a group as its last op left it, and sums that count each once. */
async function checkBills(w: World, phone: SimPhone, g: string): Promise<void> {
  const last = logOf(w, g).filter(({ entity_kind }) => entity_kind === 'expense');
  const wanted = new Map(last.map((op) => [op.entity_id, [op.rev, op.seq, op.state]]));
  const held = await phone.memory.entities(g);
  expect(new Map(held.map((each) => [each.id, [each.rev, each.lastSeq, each.state]]))).toEqual(
    wanted,
  );
  expect((await viewGroup(phone.memory, g))?.balances).toEqual(w.books.get(g)?.balances());
}

describe('SY8: a phone that has a lot to catch up on', () => {
  it('pulls 900 ops of four groups in 3 pages, and loads the one with 2,500 new ones', async () => {
    const w = await stage(2);
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const groups: Party[] = [];
    for (let n = 0; n < 5; n += 1) {
      const each = await party(w, ana, 1);
      await letIn(w, bo, each, 1);
      groups.push(each);
    }
    const [fifth, ...four] = groups.toReversed() as [Party, ...Party[]];
    const before = new Map(groups.map(({ g }) => [g, logOf(w, g).length]));
    w.net.offline(bo.name);
    for (const each of four) await pour(w, ana, each, 225);
    await pour(w, ana, fifth, 2_500);
    w.net.offline(bo.name, false);

    const { talk, rounds: ends } = await round(w, bo);
    expect(ends).toMatchObject([{ status: 'done', newOps: 900 }]);
    const syncs = syncsIn(talk);
    // Three pages, and after the load one more question, which finds nothing.
    expect(syncs.map(({ reply }) => [reply.ops.length, reply.more])).toEqual([
      [300, true],
      [300, true],
      [300, false],
      [0, false],
    ]);
    const pulled = syncs.flatMap(({ reply }) => reply.ops);
    for (const { g } of four)
      expect(pulled.filter((op) => op.group_id === g).map(({ op_id }) => op_id)).toEqual(
        idsIn(w, g).slice(before.get(g)),
      );
    // The fifth is too far behind to pull: it is told to load, and no page brings an op of it.
    expect(syncs[0]?.reply.groups.filter(({ boot }) => boot === 1).map(({ g }) => g)).toEqual([
      fifth.g,
    ]);
    expect(pulled.filter((op) => op.group_id === fifth.g)).toEqual([]);
    const things = w.ledger.entities.filter(({ group_id }) => group_id === fifth.g).length;
    expect(pagesIn(talk, fifth.g)).toHaveLength(Math.ceil(things / 300));
    for (const { g } of four) expect(pagesIn(talk, g)).toEqual([]);

    for (const { g } of groups) {
      expect(await placeOn(bo, g)).toEqual([logOf(w, g).length, 1]);
      await checkBills(w, bo, g);
    }
    await end(w);
  });

  it('folds once what lands between the pages of a load, wherever the pages are by then', async () => {
    let between: (() => Promise<void>) | null = null;
    const w = await stage(2, {
      arrives: async ({ path }) => {
        if (between === null || !path.includes('/bootstrap?after=')) return;
        const work = between;
        between = null;
        await work();
      },
    });
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const trip = await party(w, ana, 1);
    const { g, seats } = trip;
    await pour(w, ana, trip, 800);
    await rounds(w, ana);
    await join(w, bo, trip, 1);

    const things = (await ana.memory.entities(g)).map(({ id }) => id).toSorted();
    expect(things.length).toBeGreaterThan(600);
    const early = newEntityId({ now: () => w.clock.now() - DAY }, w.rng);
    const [passed = '', ahead = ''] = [things[10], things.at(-10)];
    const seat = await seatOn(ana, g);
    const landed: BillOp[] = [];
    // Once the first page is on the phone, and before the second is read.
    between = async () => {
      const s = billFor(w, g, early, seats, 4_000);
      const bill: BillOp = { ...base(w, ana, g), k: 'expense.put', e: early, b: 0, s };
      const edits = [
        await editOf(w, ana, trip, passed, 5_000),
        await editOf(w, ana, trip, ahead, 6_000),
      ];
      landed.push(bill, ...edits);
      await w.type(ana, bill, seat);
      expect(await ana.sync()).toMatchObject({ status: 'done' });
      for (const op of edits)
        expect(await w.send(ana, op, seat)).toMatchObject({ result: { status: 200 } });
    };
    w.since.isShared = true;
    const { talk } = await step(w, () => w.sync(bo));
    expect(between).toBeNull();
    const pages = pagesIn(
      talk.filter(({ phone }) => phone === bo.name),
      g,
    );
    const [first, second] = pages;
    expect(pages.map(({ ops }) => ops.length)).toEqual([300, 300, things.length - 600]);
    // Two of the three were behind the pages by then: none has them as they are now.
    const paged = pages.flatMap(({ ops }) => ops.map(({ op_id }) => op_id));
    expect(landed.map(({ id }) => paged.includes(id))).toEqual([false, false, true]);
    expect(early < (first?.after ?? '') && passed < (first?.after ?? '')).toBe(true);
    expect(ahead > (second?.after ?? '')).toBe(true);
    // All three come with the pull after the load, the last of them for the second time.
    const pulls = syncsIn(talk).filter(({ phone }) => phone === bo.name);
    expect(pulls.at(-1)?.reply.ops.map(({ op_id }) => op_id)).toEqual(landed.map(({ id }) => id));
    expect(pulls.flatMap(({ reply }) => reply.ops)).toHaveLength(3);
    expect(await placeOn(bo, g)).toEqual([logOf(w, g).length, 1]);
    await checkBills(w, bo, g);
    await end(w);
  });

  it('loads a group once whose copy was damaged on the phone, and it is right again', async () => {
    const w = await stage(2);
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const trip = await party(w, ana, 1);
    const quiet = await party(w, ana, 1);
    for (const each of [trip, quiet]) await letIn(w, bo, each, 1);
    const { e, g } = await queueBill(w, ana, trip, 1_000);
    await rounds(w, ana, bo);

    const held = await bo.memory.entity(g, e);
    const effect = Object.fromEntries(
      Object.entries(held?.effect ?? {}).map(([cur, sums]) => [
        cur,
        Object.fromEntries(Object.entries(sums).map(([seat, n]) => [seat, n * 2])),
      ]),
    );
    if (held !== null) await bo.memory.commit({ entities: [{ ...held, effect }] });
    expect((await viewGroup(bo.memory, g))?.balances).not.toEqual(w.books.get(g)?.balances());
    bo.restart();
    w.misled.add(`${bo.name}/${g}`);
    const { talk } = await round(w, bo);
    expect(pagesIn(talk, g)).toHaveLength(1);
    expect(pagesIn(talk, quiet.g)).toEqual([]);
    expect(await bo.memory.entity(g, e)).toEqual(held);
    await checkBills(w, bo, g);
    // It adds up now, so there is no second time.
    await queueBill(w, ana, trip, 3_000);
    await rounds(w, ana);
    expect(pagesIn((await round(w, bo)).talk, g)).toEqual([]);
    expect((await bo.memory.group(g))?.sums).toBe('ok');
    await end(w);
  });

  it('loads a group once whose balance was changed by hand, shows that one, and goes on', async () => {
    const w = await stage(2);
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const trip = await party(w, ana, 1);
    const { g, seats } = trip;
    await letIn(w, bo, trip, 1);
    await queueBill(w, ana, trip, 1_000);
    await rounds(w, ana, bo);
    const [first = '', second = ''] = seats;
    const off = 70_000;
    /** Moves so much between two people in the stored balance, which no op of the log says. */
    const shift = (by: number) =>
      w.server.ledger.run(
        `UPDATE groups SET balances = json_set(balances,
          '$.USD.' || ?2, coalesce(json_extract(balances, '$.USD.' || ?2), 0) + ?4,
          '$.USD.' || ?3, coalesce(json_extract(balances, '$.USD.' || ?3), 0) - ?4) WHERE id = ?1`,
        g,
        first,
        second,
        by,
      );
    const stored = async (): Promise<Effect> => {
      const sql = 'SELECT balances FROM groups WHERE id = ?1';
      const row = await w.server.ledger.first<{ balances: string }>(sql, g);
      return JSON.parse(row?.balances ?? '{}') as Effect;
    };
    await shift(off);

    // The next op brings the sums of the server along, and they are not what the rows add up to. While
    // the ledger is wrong, only what this is about is looked at.
    const seen = [];
    for (const tot of [2_000, 3_000, 4_000]) {
      const { e, s } = await queueBill(w, ana, trip, tot);
      await watch(w, () => w.sync(ana));
      seen.push(await watch(w, () => w.sync(bo)));
      expect(seen.at(-1)?.rounds).toMatchObject([{ status: 'done', newOps: 1 }]);
      expect(await bo.memory.entity(g, e)).toMatchObject({ rev: 1, state: s });
      const now = await stored();
      expect((await viewGroup(bo.memory, g))?.balances).toEqual(now);
      expect((await bo.memory.group(g))?.sums).toBe('off');
    }
    expect(seen.map(({ talk }) => pagesIn(talk, g).length)).toEqual([1, 0, 0]);
    // The server hears once that a group does not add up.
    const reports = seen.flatMap(({ talk }) => syncsIn(talk).map(({ sync }) => sync.diag?.sums));
    expect(reports.filter((sums) => sums === 1)).toHaveLength(1);

    await shift(-off);
    await rounds(w, ana, bo);
    await end(w);
  });

  it('opens the older history of 350 ops page by page, and none is missing', async () => {
    const w = await stage(2);
    const [ana, bo] = [w.phone(0), w.phone(1)];
    await signIn(w, ana);
    const trip = await party(w, ana, 1);
    const { g } = trip;
    // The last op is the one that says who joined.
    await pour(w, ana, trip, 349 - logOf(w, g).length);
    await letIn(w, bo, trip, 1);
    expect(logOf(w, g)).toHaveLength(350);
    const seqs = async () => (await bo.memory.ops(g, { limit: 1_000 })).map(({ seq }) => seq);
    expect((await seqs()).toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 100 }, (_, n) => 251 + n),
    );

    const pages = [];
    for (const more of [true, true, false]) {
      const { value, talk } = await step(w, () => bo.history(g));
      expect(value).toEqual({ more });
      pages.push(...olderIn(talk, g));
    }
    expect(pages.map(({ ops }) => ops.length)).toEqual([100, 100, 50]);
    expect((await seqs()).toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 350 }, (_, n) => 1 + n),
    );
    // There is nothing older, and the phone knows that by itself.
    const { value, talk } = await step(w, () => bo.history(g));
    expect([value, talk]).toEqual([{ more: false }, []]);
    // Old ops are read, not folded: each bill counts as it did.
    await checkBills(w, bo, g);
    await end(w);
  });
});
