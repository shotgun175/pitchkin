import { newEntityId, type PhoneOp, type SyncReply } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import { overrideDeps } from '../../src/deps';
import { Usage } from '../../src/mw/usage';
import { person, stored, visitor, type Who } from '../helpers/apply';
import { dumpAll } from '../helpers/db';
import { adds, bill, creates, op, puts, seatNo } from '../helpers/plan';
import { call, problemOf } from '../helpers/request';
import { fill, given, log, post, rowIn, sync } from '../helpers/sync';
import { tagOf } from '../helpers/world';

const rng = seededRng(10);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);
const [S0, S1] = [seatNo(0), seatNo(1)] as const;

beforeEach(() => given());
afterEach(() => overrideDeps(null));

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

  it('is 3 statements and no write when there is nothing new', async () => {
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
