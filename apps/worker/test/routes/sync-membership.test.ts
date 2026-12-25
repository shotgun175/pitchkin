import { env } from 'cloudflare:workers';
import { newEntityId, type PhoneOp } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { goneFor } from '../../src/sync/gone';
import { ctxOf, person, visitor, type Who } from '../helpers/apply';
import { adds, bill, creates, puts, seatNo } from '../helpers/plan';
import { given, sync } from '../helpers/sync';
import { makeGrant, makeGroup, makeSeat } from '../helpers/world';

const rng = seededRng(12);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** Runs a statement for one group. */
const change = (sql: string, g: string, ...more: string[]): Promise<unknown> =>
  env.LEDGER.prepare(sql)
    .bind(g, ...more)
    .run();

/** Each reason, with what leads to it: a phone that held the group. */
const REASONS: [string, string, () => Promise<{ who: Who; g: string }>][] = [
  [
    'a guest whose group is being erased',
    'purged',
    async () => {
      const g = await makeGroup({ purgingAt: 5, deletedAt: 1 });
      return { who: await visitor(g, await makeSeat(g)), g };
    },
  ],
  [
    'an account whose group is being erased',
    'purged',
    async () => {
      const [who, g] = [await person(), await makeGroup({ purgingAt: 5, deletedAt: 1 })];
      await makeSeat(g, { account: who.account as string });
      return { who, g };
    },
  ],
  [
    'an account whose name was removed',
    'removed',
    async () => {
      const [who, g] = [await person(), await makeGroup()];
      await makeSeat(g, { account: who.account as string, status: 'removed' });
      return { who, g };
    },
  ],
  ['a group that is not there', 'unknown', async () => ({ who: await visitor(), g: newId() })],
  [
    'a group of strangers',
    'unknown',
    async () => {
      const g = await makeGroup();
      await makeSeat(g);
      return { who: await person('Eve'), g };
    },
  ],
  [
    'a phone that was signed out',
    'signed_out',
    async () => {
      const [who, g] = [await visitor(), await makeGroup()];
      await makeGrant(who.device, g, await makeSeat(g), { revokedAt: 5 });
      return { who, g };
    },
  ],
  [
    'a name that somebody claimed',
    'claimed',
    async () => {
      const [other, g] = [await person('Bo'), await makeGroup()];
      const seat = await makeSeat(g, { account: other.account as string });
      return { who: await visitor(g, seat), g };
    },
  ],
  [
    'a guest whose name was removed',
    'removed',
    async () => {
      const g = await makeGroup();
      return { who: await visitor(g, await makeSeat(g, { status: 'removed' })), g };
    },
  ],
  [
    'a link that was reset',
    'link_reset',
    async () => {
      const g = await makeGroup({ linkEpoch: 2 });
      return { who: await visitor(g, await makeSeat(g)), g };
    },
  ],
];

describe('a group that is still to be made', () => {
  it('is not gone when its first op was refused, for now or for good', async () => {
    const [ana, G, H] = [await person(), newId(), newId()];
    await change(
      "UPDATE devices SET ops_day = '2026-10-15', ops_n = 1000 WHERE id = ?1",
      ana.device,
    );
    const [make, bad] = [
      creates(G),
      creates(H, { s: { name: ' ', t: 'trip', cur: 'USD', simp: 0 } }),
    ];
    const broken = { ...creates(newId()), create: 7 };
    const ops = [make, adds(seatNo(1), 'Bo', { g: G }), bad, broken] as PhoneOp[];
    const cursors = { [G]: 0, [H]: 0, [broken.g]: 0, [newId()]: 0 };
    const { results, gone } = await sync(ana, { ops, cursors });
    expect(results.map(({ status }) => status)).toEqual([429, 429, 429, 422]);
    // Only the one that no op of the request is to make.
    expect(gone).toEqual([{ g: Object.keys(cursors)[3], why: 'unknown' }]);
  });
});

describe('a group the phone holds and is no longer in', () => {
  it('is one of the 50 that a sync looks at, or of the 10 once the rows of the day are read', async () => {
    const who = await visitor();
    const groups = Array.from({ length: 60 }, newId);
    const cursors = Object.fromEntries(groups.map((g) => [g, 0]));
    const first = await sync(who, { cursors });
    // The others get no answer, and are asked for again in the next round.
    expect(first.gone).toEqual(groups.slice(0, 50).map((g) => ({ g, why: 'unknown' })));
    // A phone drops what it hears is gone, so the rest comes next.
    const rest = Object.fromEntries(groups.slice(50).map((g) => [g, 0]));
    expect((await sync(who, { cursors: rest })).gone.map(({ g }) => g)).toEqual(groups.slice(50));

    await change(
      "UPDATE devices SET rows_day = '2026-10-15', rows_n = 100000 WHERE id = ?1",
      who.device,
    );
    const slow = await sync(who, { cursors });
    expect(slow.gone.map(({ g }) => g)).toEqual(groups.slice(0, 10));
  });

  it('is gone also when the op that made it is sent once more', async () => {
    const [ana, g] = [await person(), newId()];
    const make = { ...creates(g), id: newId() };
    await sync(ana, { ops: [make] });
    await change("UPDATE seats SET status = 'removed' WHERE group_id = ?1", g);
    const { results, gone } = await sync(ana, { ops: [make], cursors: { [g]: 3 } });
    expect(results).toMatchObject([{ status: 200, replay: 1 }]);
    expect(gone).toEqual([{ g, why: 'removed' }]);
  });

  it.each(REASONS)('%s: %s', async (_name, why, make) => {
    const { who, g } = await make();
    const reply = await sync(who, { cursors: { [g]: 0 } });
    expect(reply.gone).toEqual([{ g, why }]);
    expect([reply.groups, reply.ops]).toEqual([[], []]);
  });

  it('has the reason that says most when several are true', async () => {
    const bo = (await person('Bo')).account as string;
    const old = { linkEpoch: 2 };
    const erased = { purgingAt: 5, deletedAt: 1 };
    const cases: [string, object, { status?: string; account?: string } | null, object, unknown][] =
      [
        [
          'revoked, claimed, removed, old link',
          old,
          { status: 'removed', account: bo },
          { revokedAt: 5 },
          'signed_out',
        ],
        ['claimed, removed, old link', old, { status: 'removed', account: bo }, {}, 'claimed'],
        ['removed, old link', old, { status: 'removed' }, {}, 'removed'],
        ['being erased, revoked', erased, {}, { revokedAt: 5 }, 'purged'],
        // Nobody who never had a place learns that there is such a group.
        ['being erased, no place', erased, null, {}, 'unknown'],
      ];
    for (const [name, group, seat, grant, why] of cases) {
      const [who, g] = [await visitor(), await makeGroup(group)];
      const id = await makeSeat(g, seat ?? {});
      if (seat !== null) await makeGrant(who.device, g, id, grant);
      expect(await goneFor(ctxOf(who), [g]), name).toEqual([{ g, why }]);
    }
    // An account that also has a grant: its own name decides, removed or in use.
    for (const [status, reasons] of [
      ['removed', ['removed']],
      ['active', []],
    ] as const) {
      const [who, g] = [await person(), await makeGroup()];
      await makeSeat(g, { account: who.account as string, status });
      await makeGrant(who.device, g, await makeSeat(g), { revokedAt: 5 });
      const gone = await goneFor(ctxOf(who), [g]);
      expect(
        gone.map(({ why }) => why),
        status,
      ).toEqual(reasons);
    }
  });

  it('is asked about in one statement, however many there are, and never while it is there', async () => {
    const g = await makeGroup();
    const who = await visitor(g, await makeSeat(g));
    const lost = await makeGroup();
    await makeGrant(who.device, lost, await makeSeat(lost), { revokedAt: 5 });
    const ctx = ctxOf(who);
    // The place came back between the two reads: it is in the next answer.
    expect(await goneFor(ctx, [g, lost, newId()])).toMatchObject([
      { g: lost, why: 'signed_out' },
      { why: 'unknown' },
    ]);
    expect(ctx.deps.db.usage.queries).toBe(1);
    expect(await goneFor(ctx, [])).toEqual([]);
    expect(ctx.deps.db.usage.queries).toBe(1);
  });
});

describe('what a guest sees', () => {
  it('is their own groups, and nothing of another: no row, no name, no secret', async () => {
    const [ana, mine, other] = [await person(), newId(), newId()];
    const e = newId();
    await sync(ana, {
      ops: [
        { ...creates(mine), id: newId() },
        adds(seatNo(1), 'Bo', { g: mine }),
        {
          ...creates(other, { s: { name: 'SENTINEL', t: 'trip', cur: 'USD', simp: 0 } }),
          id: newId(),
        },
        adds(seatNo(1), 'SENTINEL', { g: other }),
        puts(e, 0, bill(e, [seatNo(1)], { d: 'SENTINEL' }), { g: other }),
      ],
    });
    await change("UPDATE groups SET link_secret = 'SENTINEL' WHERE id = ?1", other);
    const guest = await visitor(mine, seatNo(1));
    const reply = await sync(guest, {
      cursors: { [mine]: 0, [other]: 0 },
      ops: [puts(e, 1, bill(e, [seatNo(1)]), { g: other })],
    });
    expect(reply.groups.map(({ g, seat, via }) => [g, seat, via])).toEqual([
      [mine, seatNo(1), 'guest'],
    ]);
    expect(reply.gone).toEqual([{ g: other, why: 'unknown' }]);
    expect(reply.results).toMatchObject([{ status: 404, code: 'not_found' }]);
    expect(reply.account).toBeNull();
    expect(JSON.stringify(reply)).not.toContain('SENTINEL');
  });

  it('comes in the order of the ids, whatever the place in each is', async () => {
    const who = await person();
    const groups = [await makeGroup(), await makeGroup(), await makeGroup()].sort();
    const [first = '', second = '', third = ''] = groups;
    for (const g of [first, third]) await makeGrant(who.device, g, await makeSeat(g));
    await makeSeat(second, { account: who.account as string });
    const made = newId();
    // The one that is made with the request has no place in what was read before.
    const reply = await sync(who, { ops: [{ ...creates(made), id: newId() }] });
    expect(reply.groups.map(({ g }) => g)).toEqual([...groups, made].sort());
  });

  it('is the name of the account where they have both', async () => {
    const [ana, g] = [await person(), newId()];
    await sync(ana, { ops: [{ ...creates(g), id: newId() }, adds(seatNo(1), 'Bo', { g })] });
    await makeGrant(ana.device, g, seatNo(1));
    const { groups } = await sync(ana, { cursors: { [g]: 4 } });
    expect(groups.map(({ seat, via }) => [seat, via])).toEqual([[seatNo(0), 'account']]);
  });
});
