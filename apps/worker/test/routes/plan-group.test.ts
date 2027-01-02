import { utf8Length, type OpResult, type PhoneOp } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import type { WriteSet } from '../../src/write/types';
import {
  ana,
  bill,
  BO,
  bo,
  CAPS,
  creates,
  G,
  guest,
  H,
  op,
  puts,
  refused,
  seatNo,
  SECRET,
  startedGroup,
  Tables,
  TODAY,
  TRIP,
  uuid,
} from '../helpers/plan';

const DAY = 86_400_000;
const E = uuid(1);
const [S0, S1] = [seatNo(0), seatNo(1)] as const;

describe('a group that is deleted', () => {
  it('is kept for 90 days, comes back, and changes nothing else', () => {
    const tables = startedGroup();
    const { results, writes } = tables.send(guest(), [op('group.delete', { b: 1 })]);
    expect(results).toMatchObject([{ status: 200, seq: 6, rev: 2 }]);
    expect(writes.heads).toEqual([{ g: G, h: 5, del: 0 }]);
    expect(JSON.parse(writes.ops[0]?.state ?? '')).toEqual({ ...TRIP, del: 1 });
    const purge = TEST_EPOCH + 7_776_000_000;
    expect(writes.groupsAfter).toMatchObject([
      { rev: 2, last_seq: 6, deleted_at: TEST_EPOCH, purge_after: purge, name: TRIP.name },
    ]);
    expect(writes.jobsUp).toEqual([
      {
        id: `purge_group:${G}`,
        kind: 'purge_group',
        due_at: purge,
        group_id: G,
        ref_id: null,
        payload: null,
      },
    ]);

    // Nothing but the restore reaches it.
    const deleted = { status: 422, code: 'rejected', reason: 'group_deleted' };
    expect(refused(tables, puts(E, 0, bill(E, [S1])))).toMatchObject(deleted);
    expect(refused(tables, op('group.delete', { b: 2 }))).toMatchObject(deleted);

    const back = op('group.restore', { b: 2 });
    const restored = tables.send(ana, [back, puts(E, 0, bill(E, [S1]))]);
    expect(restored.results.map(({ status }) => status)).toEqual([200, 200]);
    expect(restored.writes.heads).toEqual([{ g: G, h: 6, del: 1 }]);
    expect(JSON.parse(restored.writes.ops[0]?.state ?? '')).toEqual(TRIP);
    expect(restored.writes.jobsDel).toEqual([`purge_group:${G}`]);
    expect(tables.groups.get(G)).toMatchObject({ rev: 3, deleted_at: null, purge_after: null });
    expect(refused(tables, back)).toMatchObject({ status: 200, seq: 7, replay: 1 });
    expect(refused(tables, op('group.restore', { b: 3 }))).toMatchObject({
      status: 422,
      reason: 'group_not_deleted',
    });
  });

  it('loses the reason why it was put away when it comes back', () => {
    const tables = startedGroup();
    tables.one(ana, op('group.delete', { b: 1 }));
    const input = (whole: object): never => {
      const old = tables.logOf(G)[5];
      const away = { ...old, state: { ...old?.state, why: 'dormant' } };
      return { ...whole, groupOps: new Map([[G, away]]) } as never;
    };
    const { writes } = tables.send(ana, [op('group.restore', { b: 2 })], { input });
    expect(JSON.parse(writes.ops[0]?.state ?? '')).toEqual(TRIP);
  });

  it('is not deleted while a long job works on it', () => {
    const tables = startedGroup();
    tables.changeGroup({ bulk_job: 'bulk:1' });
    expect(refused(tables, op('group.delete', { b: 1 }))).toMatchObject({ reason: 'bulk_running' });
  });

  it('is a conflict on an old revision', () => {
    const tables = startedGroup();
    tables.one(ana, op('group.delete', { b: 1 }));
    expect(refused(tables, op('group.restore', { b: 1 }))).toMatchObject({
      status: 409,
      head: { seq: 6 },
      since: [{ seq: 6 }],
    });
  });
});

/** The statuses of results. */
const statuses = (results: readonly OpResult[]): number[] => results.map(({ status }) => status);

describe('the limits of a day', () => {
  const bills = [1, 2, 3].map((n) => puts(uuid(n), 0, bill(uuid(n), [S1])));

  it('stop a device at its last change, and count one change for each op', () => {
    const now = TEST_EPOCH + DAY - 90_500;
    for (const [caller, deviceOps] of [
      [guest(), 300],
      [ana, 1_000],
    ] as const) {
      const sending = { now, opsToday: deviceOps - 2, caps: { deviceOps } };
      const tables = startedGroup();
      const { results, writes } = tables.send(caller, bills, sending);
      expect(statuses(results)).toEqual([200, 200, 429]);
      expect(results[2]).toEqual({
        id: bills[2]?.id,
        status: 429,
        code: 'daily_cap',
        retry_after: 91,
      });
      expect(writes.deviceOps).toMatchObject({ id: caller.device, day: TODAY, n: 2 });
      // Neither a replay nor a refused op uses it, and neither is stopped by it.
      const full = { now, opsToday: deviceOps, caps: { deviceOps } };
      expect(refused(tables, bills[0] as never, caller, full)).toMatchObject({ replay: 1 });
      const twice = tables.send(caller, [...bills.slice(0, 2), bills[2] as never], {
        ...full,
        opsToday: deviceOps - 1,
      });
      expect(statuses(twice.results)).toEqual([200, 200, 200]);
    }
  });

  it('count a new group as one change, though it takes three ops', () => {
    const { results } = new Tables().send(ana, [creates(), creates(H)], { opsToday: 998 });
    expect(statuses(results)).toEqual([200, 200]);
    const full = new Tables().send(ana, [creates(), creates(H)], { opsToday: 999 });
    expect(statuses(full.results)).toEqual([200, 429]);
  });

  it('stop a group at 2,000 ops, and start again the next day', () => {
    const tables = startedGroup();
    tables.changeGroup({ head_seq: 7_998, quota_day: TODAY, quota_base_seq: 6_000 });
    const { results, writes } = tables.send(ana, bills);
    expect(statuses(results)).toEqual([200, 200, 429]);
    expect(results[2]).toMatchObject({ code: 'group_daily_cap', retry_after: 86_400 });
    expect(writes.groupsAfter).toMatchObject([
      { head_seq: 8_000, quota_day: TODAY, quota_base_seq: 6_000 },
    ]);
    const { writes: next } = tables.send(ana, bills.slice(2), { now: TEST_EPOCH + DAY });
    expect(next.groupsAfter).toMatchObject([
      { head_seq: 8_001, quota_day: '2026-10-16', quota_base_seq: 8_000 },
    ]);
  });

  it('of one group leave the others alone', () => {
    const tables = startedGroup();
    tables.send(ana, [creates(H)]);
    tables.changeGroup({ quota_base_seq: -2_000 });
    const other = puts(E, 0, bill(E, [S0]), { g: H });
    expect(statuses(tables.send(ana, [bills[1] as never, other]).results)).toEqual([429, 200]);
    expect(CAPS.groupOps).toBe(2_000);
    expect(refused(tables, other, bo)).toMatchObject({ status: 404 });
  });
});

describe('the bytes of a day', () => {
  const bills = [1, 2, 3].map((n) => puts(uuid(n), 0, bill(uuid(n), [S1])));
  /** The bytes of what a write stores. */
  const sizeOf = ({ ops }: WriteSet): number =>
    ops.reduce(
      (sum, each) => sum + utf8Length(`${each.state}${each.patch ?? ''}${each.delta ?? ''}`),
      0,
    );

  it('stop a device once it has stored them, and never one op earlier', () => {
    const tables = startedGroup();
    const { deviceBytes } = CAPS;
    const { results, writes } = tables.send(ana, bills, { bytesToday: deviceBytes - 1 });
    expect(results).toMatchObject([
      { status: 200 },
      { status: 429, code: 'daily_cap', retry_after: 86_400 },
      { status: 429, code: 'daily_cap' },
    ]);
    expect(writes.deviceOps).toEqual({ id: ana.device, day: TODAY, n: 1, bytes: sizeOf(writes) });
    // A replay stores nothing, and a new group is stopped like any other change.
    const full = { bytesToday: deviceBytes };
    expect(refused(tables, bills[0] as never, ana, full)).toMatchObject({ replay: 1 });
    expect(refused(tables, creates(H), ana, full)).toMatchObject({ code: 'daily_cap' });
  });

  it('stop a group, and start again the next day', () => {
    const tables = startedGroup();
    tables.send(ana, [creates(H)]);
    tables.changeGroup({ quota_bytes: CAPS.groupBytes - 1 });
    const other = puts(E, 0, bill(E, [S0]), { g: H });
    const { results, writes } = tables.send(ana, [...bills.slice(0, 2), other]);
    expect(results).toMatchObject([
      { status: 200 },
      { status: 429, code: 'group_daily_cap', retry_after: 86_400 },
      { status: 200 },
    ]);
    const [first] = writes.ops;
    const size = sizeOf({ ...writes, ops: first === undefined ? [] : [first] });
    expect(tables.groups.get(G)).toMatchObject({ quota_bytes: CAPS.groupBytes - 1 + size });
    const next = tables.send(ana, bills.slice(1, 2), { now: TEST_EPOCH + DAY });
    expect(next.writes.groupsAfter).toMatchObject([
      { quota_day: '2026-10-16', quota_bytes: sizeOf(next.writes) },
    ]);
  });
});

/** An op on the link of group G. */
const links = (k: 'link.set' | 'link.reset', from: string | null, to: string | null): PhoneOp =>
  op(k, { link: { from, to } });
/** A link that takes the place of another. */
const linkNo = (n: number): string => `${'L'.repeat(18)}${n.toString().padStart(4, '0')}`;

describe('the ways out of a group that was used up', () => {
  /** Ana's group, whose day is full. */
  const full = (spent: 'changes' | 'bytes'): Tables => {
    const tables = startedGroup();
    if (spent === 'changes') tables.changeGroup({ quota_base_seq: -1_995 });
    else tables.changeGroup({ quota_bytes: CAPS.groupBytes });
    expect(refused(tables, puts(E, 0, bill(E, [S1])))).toMatchObject({ code: 'group_daily_cap' });
    return tables;
  };

  it('stay open: whatever a guest did, the link can be reset and the group come back', () => {
    for (const spent of ['changes', 'bytes'] as const) {
      const tables = full(spent);
      expect(tables.one(guest(), op('group.delete', { b: 1 }))).toMatchObject({ status: 200 });
      const { results, writes } = tables.send(ana, [
        links('link.reset', SECRET, linkNo(1)),
        op('group.restore', { b: 2 }),
        op('group.delete', { b: 3 }),
        links('link.set', linkNo(1), null),
      ]);
      expect(statuses(results)).toEqual([200, 200, 200, 200]);
      expect(writes.heads).toEqual([{ g: G, h: 6, del: 1 }]);
      expect(writes.endGrants).toEqual([G]);
      expect(tables.groups.get(G)).toMatchObject({ link_epoch: 2, link_secret: null, rev: 4 });
    }
  });

  it('are no more than that: a link goes on again only when there is room, in a group that is there', () => {
    const tables = full('changes');
    expect(refused(tables, links('link.set', SECRET, linkNo(1)))).toMatchObject({
      code: 'group_daily_cap',
    });
    const other = startedGroup();
    other.one(ana, op('group.delete', { b: 1 }));
    expect(refused(other, links('link.set', SECRET, linkNo(1)))).toMatchObject({
      reason: 'group_deleted',
    });
  });

  it('count for the device like any other change', () => {
    const [byChanges, byBytes] = [{ opsToday: 1_000 }, { bytesToday: CAPS.deviceBytes }];
    for (const sending of [byChanges, byBytes])
      for (const change of [
        links('link.reset', SECRET, linkNo(1)),
        links('link.set', SECRET, null),
        op('group.delete', { b: 1 }),
      ])
        expect(refused(startedGroup(), change, ana, sending)).toMatchObject({ code: 'daily_cap' });
  });
});

describe('the resets of a day', () => {
  it('are 10 by guests and 20 by the accounts, counted apart', () => {
    const tables = startedGroup();
    let last: string = SECRET;
    let made = 0;
    const reset = (): PhoneOp => links('link.reset', last, linkNo(made + 1));
    const some = (n: number, who: typeof ana): void => {
      for (let i = 0; i < n; i += 1) {
        expect(tables.one(who, reset())).toMatchObject({ status: 200 });
        made += 1;
        last = linkNo(made);
      }
    };
    some(10, guest());
    // An account whose place comes from the link is counted with the guests.
    const byLink = { ...guest(), account: BO };
    for (const who of [guest(), byLink])
      expect(refused(tables, reset(), who)).toMatchObject({
        status: 429,
        code: 'group_daily_cap',
        retry_after: 86_400,
      });
    some(20, ana);
    expect(refused(tables, reset(), ana)).toMatchObject({ code: 'group_daily_cap' });
    expect(tables.groups.get(G)).toMatchObject({
      quota_guest_resets: 10,
      quota_account_resets: 20,
    });
    // Only an account's reset starts a new count of the phones that join.
    expect(tables.groups.get(G)).toMatchObject({ link_epoch: 31, join_epoch: 31 });
    // One that is there already is a replay, and turning the link off stays possible.
    expect(refused(tables, links('link.reset', linkNo(1), last))).toMatchObject({ replay: 1 });
    expect(tables.one(guest(), links('link.set', last, null))).toMatchObject({ status: 200 });
    const next = links('link.reset', null, linkNo(99));
    const { writes } = tables.send(guest(), [next], { now: TEST_EPOCH + DAY });
    expect(writes.groupsAfter).toMatchObject([
      { quota_guest_resets: 1, quota_account_resets: 0, link_epoch: 32, join_epoch: 31 },
    ]);
  });
});

describe('the deletions of a day', () => {
  /** Ana's group, whose day is full on both counts. */
  const full = (): Tables => {
    const tables = startedGroup();
    tables.changeGroup({ quota_base_seq: -1_995, quota_bytes: CAPS.groupBytes });
    return tables;
  };
  /** The next deletion or restore of the group. */
  const next = (tables: Tables, k: 'group.delete' | 'group.restore'): PhoneOp =>
    op(k, { b: tables.groups.get(G)?.rev });
  const spent = { status: 429, code: 'group_daily_cap', retry_after: 86_400 };

  it('are 10 by guests and 20 by the accounts, and whoever deletes last can be undone', () => {
    const tables = full();
    // A guest that deletes and restores in turn, for as long as anything lands.
    let landed = 0;
    for (let i = 0; i < 300; i += 1) {
      const k = i % 2 === 0 ? 'group.delete' : 'group.restore';
      if (tables.one(guest(), next(tables, k)).status === 200) landed += 1;
    }
    expect(landed).toBe(20);
    expect(tables.groups.get(G)).toMatchObject({ deleted_at: null, quota_guest_deletes: 10 });
    // An account whose place comes from the link is counted with the guests.
    for (const who of [guest(), { ...guest(), account: BO }])
      expect(refused(tables, next(tables, 'group.delete'), who)).toMatchObject(spent);

    // The accounts have all of theirs, and the restore after the last one lands.
    for (let i = 0; i < 20; i += 1) {
      expect(tables.one(ana, next(tables, 'group.delete'))).toMatchObject({ status: 200 });
      expect(tables.one(guest(), next(tables, 'group.restore'))).toMatchObject({ status: 200 });
    }
    expect(refused(tables, next(tables, 'group.delete'), ana)).toMatchObject(spent);
    expect(tables.groups.get(G)).toMatchObject({
      deleted_at: null,
      quota_guest_deletes: 10,
      quota_account_deletes: 20,
      // The resets are counted by themselves.
      quota_guest_resets: 0,
      quota_account_resets: 0,
    });
    expect(tables.one(guest(), links('link.reset', SECRET, linkNo(1)))).toMatchObject({
      status: 200,
    });

    const { writes } = tables.send(guest(), [next(tables, 'group.delete')], {
      now: TEST_EPOCH + DAY,
    });
    expect(writes.groupsAfter).toMatchObject([
      { quota_guest_deletes: 1, quota_account_deletes: 0, quota_guest_resets: 0 },
    ]);
  });

  it('are counted when one lands, not when it is refused or sent again', () => {
    const tables = startedGroup();
    const away = op('group.delete', { b: 1 });
    expect(refused(tables, op('group.delete', { b: 7 }))).toMatchObject({ code: 'conflict' });
    tables.one(guest(), away);
    expect(refused(tables, away, guest())).toMatchObject({ replay: 1 });
    expect(refused(tables, op('group.delete', { b: 2 }), guest())).toMatchObject({
      reason: 'group_deleted',
    });
    expect(tables.groups.get(G)).toMatchObject({ quota_guest_deletes: 1 });
  });

  it('are what bounds the restores, and no other way out lands when there is nothing to do', () => {
    const tables = full();
    // Every one of these writes nothing, which refused checks.
    expect(refused(tables, op('group.restore', { b: 1 }))).toMatchObject({
      reason: 'group_not_deleted',
    });
    tables.one(ana, links('link.set', SECRET, null));
    for (const from of [null, SECRET])
      expect(refused(tables, links('link.set', from, null))).toMatchObject({ replay: 1 });
    expect(refused(tables, links('link.reset', null, null))).toMatchObject({ reason: 'invalid' });
    tables.one(ana, op('group.delete', { b: 1 }));
    for (const from of [null, SECRET])
      expect(refused(tables, links('link.set', from, null))).toMatchObject({ replay: 1 });
    expect(refused(tables, op('group.delete', { b: 2 }))).toMatchObject({
      reason: 'group_deleted',
    });
  });
});
