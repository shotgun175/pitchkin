import { env } from 'cloudflare:workers';
import { newEntityId, type PhoneOp, type SyncReply } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import { overrideDeps } from '../../src/deps';
import { Usage } from '../../src/mw/usage';
import { person, stored, visitor, type Who } from '../helpers/apply';
import { dumpAll } from '../helpers/db';
import {
  adds,
  ana as owner,
  bill,
  creates,
  H as OTHER,
  op,
  puts,
  seatNo,
  SECRET,
  startedGroup,
  TRIP,
} from '../helpers/plan';
import { call, problemOf } from '../helpers/request';
import { fill, given, log, post, rowIn, sync } from '../helpers/sync';
import { makeGrant, makeGroup, makeSeat, tagOf } from '../helpers/world';

const rng = seededRng(10);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);
const [S0, S1] = [seatNo(0), seatNo(1)] as const;

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** What the last request read, as the database counts it. To write the count reads a row more. */
function readLast(): number {
  const { rr = 0, rw = 0 } = log.requests.at(-1) ?? {};
  return rr - rw;
}

/** Ana's group with Bo in it and a bill, and what her phone holds of it. */
async function started(): Promise<{
  g: string;
  e: string;
  ana: Who;
  cursors: { [g: string]: number };
}> {
  const [g, e, ana] = [newId(), newId(), await person()];
  const ops = [
    { ...creates(g), id: newId() },
    adds(S1, 'Bo', { g }),
    puts(e, 0, bill(e, [S0, S1]), { g }),
  ];
  const { results } = await sync(ana, { ops });
  expect(results.map(({ status }) => status)).toEqual([200, 200, 200]);
  return { g, e, ana, cursors: { [g]: 5 } };
}

describe('a sync', () => {
  it('writes, and brings back the ops of the phone itself with the group they made', async () => {
    const [g, e, ana] = [newId(), newId(), await person()];
    const first = { ...creates(g), id: newId() };
    const put = puts(e, 0, bill(e, [S0, S1]), { g });
    const reply = await sync(ana, { ops: [first, adds(S1, 'Bo', { g }), put] });
    expect(reply).toMatchObject({
      now: TEST_EPOCH,
      me: { account: ana.account, tag: await tagOf(ana.device) },
      gone: [],
      more: false,
    });
    expect(reply.ops.map(({ seq, op_id }) => [seq, op_id]).at(-1)).toEqual([5, put.id]);
    expect(reply.ops).toEqual((await stored(g)).ops);
    expect(reply.groups).toEqual([
      {
        g,
        seat: S0,
        via: 'account',
        kind: 'group',
        name: 'Lakeside cabin',
        head_seq: 5,
        rev: 1,
        epoch: 1,
        balances: { USD: { [S0]: 500, [S1]: -500 } },
        link_secret: 'abcdefghijklmnopqrstuv',
        link_epoch: 1,
        deleted_at: null,
        purge_after: null,
      },
    ]);
    // The same request again, as after a lost answer, brings the same again.
    const again = await sync(ana, { ops: [first, adds(S1, 'Bo', { g, id: reply.ops[3]?.op_id })] });
    expect(again.results.every((result) => 'replay' in result)).toBe(true);
    expect(again.ops).toEqual(reply.ops);
  });

  it('answers the state of the text that is stored, not what the phone sent', async () => {
    const { g, ana, cursors } = await started();
    const s = { name: ' Zoe\u{308}   Lee ', st: 'active' };
    const { ops } = await sync(ana, { cursors, ops: [adds(seatNo(2), '', { g, s })] });
    expect(ops.map(({ state }) => state)).toEqual([{ name: 'Zo\u{EB} Lee', st: 'active' }]);
  });

  it('refuses one op of three on its own', async () => {
    const { g, ana, cursors } = await started();
    const ops = [
      adds(seatNo(2), 'Cy', { g }),
      adds(seatNo(3), ' ', { g }),
      adds(seatNo(4), 'Di', { g }),
    ];
    const { results, ops: pulled } = await sync(ana, { cursors, ops });
    expect(results.map(({ status }) => status)).toEqual([200, 422, 200]);
    expect(pulled.map(({ entity_id }) => entity_id)).toEqual([seatNo(2), seatNo(4)]);
    expect((await stored(g)).ops).toHaveLength(7);
  });

  it('shows a member what the others did, and the group as it is after them', async () => {
    const { g, ana, cursors } = await started();
    const guest = await visitor(g, S1);
    await sync(guest, { cursors, ops: [op('group.delete', { g, b: 1 })] });
    const reply = await sync(ana, { cursors });
    expect(reply.ops.map(({ kind, actor_kind }) => [kind, actor_kind])).toEqual([
      ['group.delete', 'guest'],
    ]);
    expect(rowIn(reply, g)).toMatchObject({ head_seq: 6, rev: 2, deleted_at: TEST_EPOCH });
  });

  it('counts what violated the content policy, and nothing of a name it does not know', async () => {
    const usage = new Usage();
    given({ usage });
    await sync(await person(), {
      diag: { csp: 3, dirs: { 'script-src': 2, sentinel: 1 }, sums: 0 },
    });
    const counts = usage.take();
    expect(counts['csp']).toBe(3);
    expect(JSON.stringify(counts)).not.toContain('sentinel');
  });
});

describe('a request that is not one', () => {
  /** A bill of some lines for some seats, which weighs one more than their product. */
  const heavy = (lines: number, seats: number): PhoneOp => {
    const claims = Object.fromEntries(Array.from({ length: seats }, (_, i) => [seatNo(i), 1]));
    const items = { lines: Array.from({ length: lines }, () => ({ claims })), claimOpen: 0 };
    return puts(newId(), 0, { owed: claims, items });
  };

  it('is too heavy past 5,000, whatever else is wrong with it', async () => {
    const ana = await person();
    const before = await dumpAll();
    const wrong = { ops: [heavy(50, 98), heavy(9, 11)], cursors: 'no map' as never };
    const refused = await problemOf(await post(ana, wrong));
    expect(refused).toEqual([413, 'too_heavy', { weight: 5_001, allowed: 5_000 }]);
    // One less is let through to the schema.
    const light = { ops: [heavy(50, 98), heavy(1, 98)], cursors: 'no map' as never };
    expect((await problemOf(await post(ana, light))).slice(0, 2)).toEqual([400, 'invalid']);
    expect(await dumpAll()).toEqual(before);
  });

  describe('has too many names', () => {
    const many = (n: number): string[] => Array.from({ length: n }, (_, i) => seatNo(i));
    const map = (n: number): object => Object.fromEntries(many(n).map((seat) => [seat, 1]));
    const wrong = { cursors: 'no map' as never };
    const expense = { ek: 'expense', e: newId(), b: 1, u: 1 };
    const notes = '\u{1F600}'.repeat(2_000);
    const says = (text: string): PhoneOp =>
      op('comment.add', { e: newId(), s: { on: newId(), text } });

    it.each<[string, (n: number) => object]>([
      ['who owe', (n) => ({ owed: map(n) })],
      ['in the split only', (n) => ({ owed: {}, split: { m: 'shares', in: map(n) } })],
      ['who pay', (n) => ({ owed: map(1), pay: many(n).map((s) => ({ s, a: 1 })) })],
    ])('past 2,500, %s', async (_where, state) => {
      const ana = await person();
      const before = await dumpAll();
      const bills = (last: number): PhoneOp[] =>
        [...Array.from({ length: 49 }, () => 30), last].map((n) => puts(newId(), 0, state(n)));
      const refused = await problemOf(await post(ana, { ...wrong, ops: bills(31) }));
      expect(refused).toEqual([413, 'too_heavy', { names: 2_501, most: 2_500 }]);
      // One less is let through to the schema.
      const light = await problemOf(await post(ana, { ...wrong, ops: bills(30) }));
      expect(light.slice(0, 2)).toEqual([400, 'invalid']);
      expect(await dumpAll()).toEqual(before);
    });

    it.each<[string, number, number, () => PhoneOp]>([
      ['edits', 11, 220, () => puts(newId(), 1, { owed: map(1) })],
      ['deletions', 11, 220, () => op('expense.delete', { e: newId(), b: 1 })],
      ['undos', 5, 470, () => op('undo', expense)],
      ['returns to an old version', 5, 470, () => op('version.restore', expense)],
      ['undos of comments', 17, 145, () => op('undo', { ...expense, ek: 'comment' })],
      ['long comments', 17, 145, () => says('\u{1F600}'.repeat(1_000))],
      ['bills with long notes', 9, 271, () => puts(newId(), 0, { owed: map(1), notes })],
    ])('when it has more %s than %i', async (_what, fit, names, make) => {
      const ana = await person();
      const ops = Array.from({ length: fit + 1 }, make);
      const refused = await problemOf(await post(ana, { ...wrong, ops }));
      expect(refused).toEqual([413, 'too_heavy', { names: names * (fit + 1), most: 2_500 }]);
      const light = await problemOf(await post(ana, { ...wrong, ops: ops.slice(1) }));
      expect(light.slice(0, 2)).toEqual([400, 'invalid']);
    });
  });

  it.each([[null], [[]], ['text'], [{ ops: 7 }], [{ ops: [null] }]])(
    'is invalid: %j',
    async (body) => {
      const { cookie } = await person();
      const text = JSON.stringify(body);
      const response = await call('/api/sync', { method: 'POST', body: text, cookie });
      expect((await problemOf(response)).slice(0, 2)).toEqual([400, 'invalid']);
    },
  );

  it('needs a session', async () => {
    const response = await call('/api/sync', { method: 'POST', body: {} });
    expect(await problemOf(response)).toEqual([401, 'signed_out']);
  });
});

describe('whose ops they are', () => {
  it('belong to nobody when the phone does not know that its session changed', async () => {
    const { g, ana, cursors } = await started();
    const guest = await visitor(g, S1);
    const before = await stored(g);
    const own = await tagOf(ana.device);
    for (const tag of [null, await tagOf(guest.device)]) {
      const ops = [adds(seatNo(2), 'Cy', { g }), op('unsupported', { g })];
      const reply = await sync(ana, { tag, ops, cursors: { [g]: 4 } });
      expect(reply.results).toEqual(ops.map(({ id }) => ({ id, status: 409, code: 'busy' })));
      expect(reply.me).toEqual({ account: ana.account, tag: own });
      expect(reply.ops.map(({ seq }) => seq)).toEqual([5]);
      expect(await stored(g)).toEqual(before);
    }
    const reply = await sync(ana, { ops: [adds(seatNo(2), 'Cy', { g })], cursors });
    expect(reply.results).toMatchObject([{ status: 200 }]);
  });

  it('belong to nobody when somebody signed in on the phone of a guest, whose tag it keeps', async () => {
    const { g, ana, cursors } = await started();
    const guest = await visitor(g, S1);
    const before = await stored(g);
    const ops = [adds(seatNo(2), 'Cy', { g }), op('unsupported', { g })];
    const busy = ops.map(({ id }) => ({ id, status: 409, code: 'busy' }));
    // The phone still takes Ana for the guest, or the guest for Ana, or Ana for somebody else.
    for (const [who, account] of [
      [ana, null],
      [guest, ana.account],
      [ana, newId()],
    ] as const) {
      const reply = await sync(who, { account, ops, cursors });
      expect(reply.results).toEqual(busy);
      expect(reply.me).toEqual({ account: who.account, tag: await tagOf(who.device) });
      expect(await stored(g)).toEqual(before);
    }
    expect((await sync(guest, { ops: ops.slice(0, 1), cursors })).results).toMatchObject([
      { status: 200 },
    ]);
  });
});

describe('what a sync reads', () => {
  /** What the row of a device counts for today. */
  const rowsOf = async (who: Who): Promise<unknown> =>
    env.LEDGER.prepare('SELECT rows_n FROM devices WHERE id = ?1').bind(who.device).first('rows_n');

  /** Puts a device into some groups with 3 ops each, and gives the cursors of a phone that has them. */
  async function inGroups(who: Who, n: number): Promise<Record<string, number>> {
    const cursors: Record<string, number> = {};
    for (let i = 0; i < n; i += 1) {
      const g = await makeGroup();
      const seat = await makeSeat(g, who.account === null ? {} : { account: who.account });
      if (who.account === null) await makeGrant(who.device, g, seat);
      await fill(g, 3);
      cursors[g] = 3;
    }
    return cursors;
  }
  it('is free up to 40, as the database counts them, whatever they were for', async () => {
    for (const who of [await person(), await visitor()]) {
      const cursors = await inGroups(who, 5);
      await sync(who, { cursors });
      let counted = (await rowsOf(who)) as number;
      const [g = ''] = Object.keys(cursors);
      const seen: boolean[] = [];
      for (let n = 0; n <= 15; n += 1) {
        // One new op more each time, until the sync passes the 40.
        if (n > 0) await fill(g, 3 + n);
        await sync(who, { cursors });
        const over = Math.max(0, readLast() - 40);
        seen.push(over > 0);
        counted += over;
        expect([n, await rowsOf(who)]).toEqual([n, counted]);
        expect((log.requests.at(-1)?.rw ?? 0) > 0).toBe(over > 0);
      }
      expect([seen[0], seen.at(-1)]).toEqual([false, true]);
    }
  });

  it('is counted beyond that, for many groups and for an old cursor that is sent again', async () => {
    const who = await visitor();
    const cursors = await inGroups(who, 30);
    const cost = async (): Promise<number> => {
      const start = (await rowsOf(who)) as number;
      await sync(who, { cursors });
      const rows = ((await rowsOf(who)) as number) - start;
      expect(rows).toBe(readLast() - 40);
      return rows;
    };
    await cost();
    const idle = await cost();
    expect(idle).toBeGreaterThan(30);
    const [g = ''] = Object.keys(cursors);
    await fill(g, 103);
    // 100 ops, two rows each, every time.
    for (let i = 0; i < 3; i += 1) expect(await cost()).toBeGreaterThanOrEqual(idle + 200);
  });

  it('is counted for what is read before a write as well', async () => {
    const { g, e, ana } = await started();
    await fill(g, 305);
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        "UPDATE ops SET entity_kind = 'expense', kind = 'expense.put', entity_id = ?2, rev = seq - 4, prev_seq = seq - 1 WHERE group_id = ?1 AND seq > 5",
      ).bind(g, e),
      env.LEDGER.prepare(
        'UPDATE entities SET rev = 301, last_seq = 305 WHERE group_id = ?1 AND id = ?2',
      ).bind(g, e),
    ]);
    const cursors = { [g]: 305 };
    await sync(ana, { cursors });
    const start = (await rowsOf(ana)) as number;
    await sync(ana, { cursors, ops: [op('expense.delete', { g, e, b: 1 })] });
    expect(((await rowsOf(ana)) as number) - start).toBeGreaterThan(300);
  });

  it.each([
    ['guest', 50_000],
    ['account', 100_000],
  ])(
    'is little past the day of a %s, %i rows: 10 ops a page, and none of its own',
    async (kind, day) => {
      const { g, e, ana } = await started();
      const who = kind === 'account' ? ana : await visitor(g, S1);
      await fill(g, 200);
      const spend = (n: number): Promise<unknown> =>
        env.LEDGER.prepare("UPDATE devices SET rows_day = '2026-10-15', rows_n = ?2 WHERE id = ?1")
          .bind(who.device, n)
          .run();
      const H = newId();
      const ops = [
        puts(e, 1, bill(e, [S0]), { g }),
        { ...creates(H), id: newId() },
        op('undo', { g }),
      ];
      await spend(day - 1);
      expect((await sync(who, { cursors: { [g]: 100 } })).ops).toHaveLength(100);
      await spend(day);
      const { ops: stored } = await dumpAll();
      const reply = await sync(who, { cursors: { [g]: 100, [H]: 0 }, ops });
      expect(reply.ops.map(({ seq }) => seq)).toEqual(
        Array.from({ length: 10 }, (_, i) => 101 + i),
      );
      expect(reply.more).toBe(true);
      expect(reply.results).toEqual(
        ops.map(({ id }) => ({ id, status: 429, code: 'daily_cap', retry_after: 86_400 })),
      );
      expect((await dumpAll()).ops).toEqual(stored);
      // However often it asks, a request costs less than the rows that each has free, and writes nothing.
      for (let i = 0; i < 3; i += 1) {
        const again = await sync(who, { cursors: { [g]: 100 } });
        expect([again.ops.length, again.more]).toEqual([10, true]);
        expect(readLast()).toBeLessThan(40);
        expect(log.requests.at(-1)?.rw).toBe(0);
      }
      given({}, TEST_EPOCH + 86_400_000);
      const next = await sync(who, { cursors: { [g]: 100 }, ops: ops.slice(0, 1) });
      expect([next.results[0]?.status, next.ops.length]).toEqual([200, 101]);
    },
  );
});

describe('the ways out, for a device that has read all its rows', () => {
  const daily = { status: 429, code: 'daily_cap', retry_after: 86_400 };
  /** Uses up the rows of a device for today, for a phone of either kind. */
  const spend = (who: Who): Promise<unknown> =>
    env.LEDGER.prepare("UPDATE devices SET rows_day = '2026-10-15', rows_n = 100000 WHERE id = ?1")
      .bind(who.device)
      .run();
  /** Ana's group, filled for days, with a guest in it who then deletes it. */
  async function spammed(): Promise<{ g: string; e: string; ana: Who; guest: Who }> {
    const { g, e, ana } = await started();
    const guest = await visitor(g, S1);
    await fill(g, 2_500);
    await env.LEDGER.prepare(
      "UPDATE groups SET quota_day = '2026-10-15', quota_base_seq = 0, quota_bytes = 16777216 WHERE id = ?1",
    )
      .bind(g)
      .run();
    await spend(ana);
    const { results } = await sync(guest, { ops: [op('group.delete', { g, b: 1 })] });
    expect(results).toMatchObject([{ status: 200 }]);
    return { g, e, ana, guest };
  }
  const [next, last] = ['B'.repeat(22), 'C'.repeat(22)] as const;
  const links = (g: string, k: string, from: string | null, to: string | null): PhoneOp =>
    op(k, { g, link: { from, to } });

  it('stay open: the group comes back, its link changes and goes off, and nothing else lands', async () => {
    const { g, e, ana, guest } = await spammed();
    // Behind by so much that it has to load the group, which it may not.
    const cursors = { [g]: 5 };
    /** One way out, between a bill and a name, which wait for the next day. */
    const leaves = async (way: PhoneOp): Promise<SyncReply> => {
      const late = newId();
      const reply = await sync(ana, {
        cursors,
        ops: [puts(late, 0, bill(late, [S0]), { g }), way, adds(seatNo(7), 'Di', { g })],
      });
      expect([reply.results[0], reply.results[2]]).toMatchObject([daily, daily]);
      const { rr = 0, rw = 0 } = log.requests.at(-1) ?? {};
      expect([way.k, rr < 40, rw < 40]).toEqual([way.k, true, true]);
      return reply;
    };
    // The row of the group says what became of it, though its ops do not come.
    const back = await leaves(op('group.restore', { g, b: 2 }));
    expect(back.results[1]).toMatchObject({ status: 200, seq: 2_502, rev: 3 });
    const alive = { deleted_at: null, purge_after: null, head_seq: 2_502, boot: 1 };
    expect(rowIn(back, g)).toMatchObject(alive);
    const reset = await leaves(links(g, 'link.reset', SECRET, next));
    expect(reset.results[1]).toMatchObject({ status: 200, seq: 2_503 });
    expect(rowIn(reset, g)).toMatchObject({ link_secret: next, link_epoch: 2, head_seq: 2_503 });
    expect((await sync(guest)).groups).toEqual([]);
    const off = await leaves(links(g, 'link.set', next, null));
    expect(off.results[1]).toMatchObject({ status: 200, seq: 2_504 });
    expect(rowIn(off, g)).toMatchObject({ link_secret: null, head_seq: 2_504 });

    const after = await dumpAll();
    for (const no of [
      links(g, 'link.set', null, last),
      op('group.set', { g, b: 3, p: { name: 'Mine' } }),
      op('group.delete', { g, b: 3 }),
      op('undo', { g, ek: 'expense', e, b: 1, u: 5 }),
      { ...creates(newId()), id: newId() },
    ])
      expect((await sync(ana, { ops: [no] })).results).toMatchObject([daily]);
    expect(await dumpAll()).toEqual(after);
  });

  it('stay open to a guest too, who goes on with pages of 10', async () => {
    const { g, guest } = await spammed();
    await spend(guest);
    const reply = await sync(guest, {
      cursors: { [g]: 2_480 },
      ops: [op('group.restore', { g, b: 2 })],
    });
    expect(reply.results).toMatchObject([{ status: 200, seq: 2_502 }]);
    expect(rowIn(reply, g)).toMatchObject({ deleted_at: null, head_seq: 2_502 });
    expect([reply.ops.map(({ seq }) => seq), reply.more]).toEqual([
      Array.from({ length: 10 }, (_, i) => 2_481 + i),
      true,
    ]);
  });

  it('tell of a conflict, and read little for it however often the group changed', async () => {
    const { g, ana } = await spammed();
    // 300 changes of its settings, and 100 phones that hold a place.
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
        INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind, state, created_at)
        SELECT ?1, 2501 + i, 'x' || i, 'group.delete', 'group', ?1, 2 + i, 2500 + i, 'guest', ?2, 1 FROM n`,
      ).bind(g, JSON.stringify({ ...TRIP, del: 1 })),
      env.LEDGER.prepare(
        'UPDATE groups SET rev = 302, last_seq = 2801, head_seq = 2801 WHERE id = ?1',
      ).bind(g),
    ]);
    for (let i = 0; i < 100; i += 1) await makeGrant((await visitor()).device, g, S1);
    const before = await dumpAll();
    const late: [PhoneOp, object][] = [
      [
        op('group.restore', { g, b: 1 }),
        { head: { kind: 'group.delete', rev: 302 }, since: [], more: 1 },
      ],
      [links(g, 'link.reset', next, last), { head: null, link: { secret: SECRET, epoch: 1 } }],
      [links(g, 'link.set', next, null), { head: null, link: { secret: SECRET, epoch: 1 } }],
    ];
    for (const [way, tells] of late) {
      const { results } = await sync(ana, { ops: [way] });
      expect(results).toMatchObject([{ status: 409, code: 'conflict', ...tells }]);
      expect(readLast()).toBeLessThan(40);
    }
    expect(await dumpAll()).toEqual(before);
  });

  it('end with the changes that the device may make in a day', async () => {
    const { g, ana } = await spammed();
    await env.LEDGER.prepare(
      "UPDATE devices SET ops_day = '2026-10-15', ops_n = 1000 WHERE id = ?1",
    )
      .bind(ana.device)
      .run();
    const { results } = await sync(ana, { ops: [op('group.restore', { g, b: 2 })] });
    expect(results).toMatchObject([daily]);
  });
});

describe('the balances of a group', () => {
  it('go out as they are stored, unread unless an op of the request is about the group', async () => {
    const { g, ana } = await started();
    const other = newId();
    await sync(ana, { ops: [{ ...creates(other), id: newId() }] });
    const odd = `{"USD" : {"${S0}":5.0e2, "${S1}":-500}}`;
    await env.LEDGER.prepare('UPDATE groups SET balances = ?2 WHERE id = ?1').bind(g, odd).run();
    const idle = await (await post(ana, { ops: [adds(S1, 'Di', { g: other })] })).text();
    expect(idle).toContain(`"balances":${odd}`);
    const busy = await (await post(ana, { ops: [adds(seatNo(2), 'Di', { g })] })).text();
    expect(busy).toContain(`"balances":{"USD":{"${S0}":500,"${S1}":-500}}`);
  });

  it('that cannot be read stop only the ops of that group', () => {
    const tables = startedGroup();
    tables.send(owner, [creates(OTHER)]);
    tables.changeGroup({ balances: 'no text of balances' });
    const { results } = tables.send(owner, [adds(S1, 'Di', { g: OTHER })]);
    expect(results).toMatchObject([{ status: 200 }]);
    expect(() => tables.send(owner, [adds(seatNo(9), 'Di')])).toThrow(SyntaxError);
  });
});

describe('what a sync costs', () => {
  /** The figures of the last request against the budget of a scenario. */
  function within(scenario: string): void {
    const budget = BUDGETS[`POST /api/sync#${scenario}`];
    const { q = 99, rr = 99_999, rw = 99_999 } = log.requests.at(-1) ?? {};
    expect(q, `${scenario} queries`).toBeLessThanOrEqual(budget?.queries ?? 0);
    expect(rr, `${scenario} rows read`).toBeLessThanOrEqual(budget?.read ?? 0);
    expect(rw, `${scenario} rows written`).toBe(budget?.written);
  }
  /** What a phone that is up to date sends, after a first sync that warms the isolate. */
  async function upToDate(ana: Who): Promise<{ account_seq: number; account_rev: number }> {
    const { account } = (await sync(ana)) as SyncReply;
    return { account_seq: account?.seq ?? 0, account_rev: account?.rev ?? 0 };
  }

  it('has a budget of 3 statements and no write when there is nothing new', async () => {
    const { ana, cursors } = await started();
    const rest = await upToDate(ana);
    // Ten groups, as people have.
    const all: Record<string, number> = { ...cursors };
    for (let i = 0; i < 9; i += 1) {
      const g = newId();
      await sync(ana, { ops: [{ ...creates(g), id: newId() }] });
      all[g] = 3;
    }
    const before = await dumpAll();
    const reply = await sync(ana, { cursors: all, ...rest });
    expect([reply.ops, reply.account, reply.more]).toEqual([[], null, false]);
    expect(log.requests.at(-1)?.q).toBeLessThanOrEqual(3);
    within('nothing-new');
    expect(await dumpAll()).toEqual(before);
  });

  it('stays in its budget for one op, for 50 and for a full page', async () => {
    const { g, e, ana, cursors } = await started();
    const rest = await upToDate(ana);
    await sync(ana, { cursors, ...rest, ops: [puts(e, 1, bill(e, [S0]), { g })] });
    within('one-op');
    const ops = Array.from({ length: 50 }, () => newId()).map((id) =>
      puts(id, 0, bill(id, [S0, S1]), { g }),
    );
    const { results } = await sync(ana, { cursors: { [g]: 6 }, ...rest, ops });
    expect(new Set(results.map(({ status }) => status))).toEqual(new Set([200]));
    within('fifty-ops');
    await fill(g, 400);
    const { ops: page, more } = await sync(ana, { cursors: { [g]: 0 }, ...rest });
    expect([page.length, more]).toEqual([300, true]);
    within('full-page');
  });
});
