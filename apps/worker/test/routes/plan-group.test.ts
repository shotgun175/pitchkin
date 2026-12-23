import type { OpResult } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import {
  ana,
  bill,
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
      expect(writes.deviceOps).toEqual({ id: caller.device, day: TODAY, n: 2 });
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
