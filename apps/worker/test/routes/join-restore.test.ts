import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import { apply, interrupted, stored, visitor } from '../helpers/apply';
import { dumpAll } from '../helpers/db';
import {
  ANA,
  asNew,
  askJoin,
  BO,
  CY,
  DAY,
  grantOf,
  join,
  opsFrom,
  peek,
  putAway,
  run,
  shared,
} from '../helpers/join';
import { op } from '../helpers/plan';
import { problemOf } from '../helpers/request';
import { checkRows } from '../helpers/story';
import { given, rowIn, sync } from '../helpers/sync';

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** The jobs of a group. */
const jobsOf = async (g: string): Promise<unknown[]> =>
  (await dumpAll()).jobs.filter(({ group_id }) => group_id === g);

describe('a group that was put away', () => {
  it('comes back with a phone that finds its old name in the peek', async () => {
    const { g } = await shared();
    await putAway(g);
    expect(await jobsOf(g)).toHaveLength(1);
    const { seats } = await peek(g);
    const bo = seats.find(({ name }) => name === 'Bo');
    const { seat, phone } = await join(g, { seat: bo?.id, restore: true });
    expect(seat).toBe(BO);
    const after = await stored(g);
    expect(after.seats).toHaveLength(4);
    expect(after.group).toMatchObject({
      deleted_at: null,
      purge_after: null,
      purging_at: null,
      last_activity_at: TEST_EPOCH,
      head_seq: 9,
      rev: 3,
      last_seq: 8,
    });
    expect(await jobsOf(g)).toEqual([]);
    expect(await opsFrom(g, 8)).toMatchObject([
      {
        kind: 'group.restore',
        entity_kind: 'group',
        rev: 3,
        prev_seq: 7,
        actor_seat_id: BO,
        actor_kind: 'guest',
        state: '{"name":"Lakeside cabin","t":"trip","cur":"USD","simp":0}',
        client_at: null,
      },
      { kind: 'device.join', actor_seat_id: BO, state: `{"s":"${BO}","n":0}` },
    ]);
    checkRows(after);
    expect(rowIn(await sync(phone), g)).toMatchObject({ deleted_at: null, seat: BO });
    expect(await peek(g)).not.toHaveProperty('deleted');
  });

  it('comes back with a new name as well', async () => {
    const { g } = await shared();
    await putAway(g);
    const { seat, phone } = await join(g, { ...asNew('Eve'), restore: true });
    expect((await opsFrom(g, 8)).map(({ kind }) => kind)).toEqual([
      'group.restore',
      'seat.add',
      'device.join',
    ]);
    expect(await grantOf(phone, g)).toMatchObject({ seat_id: seat });
    checkRows(await stored(g));
  });

  it('comes back only when it is asked for', async () => {
    const { g } = await shared();
    await putAway(g);
    const before = await dumpAll();
    for (const body of [{ seat: BO }, { seat: BO, restore: false }, { seat: ANA }])
      expect(await problemOf(await askJoin(g, body))).toEqual([409, 'conflict']);
    expect(await problemOf(await askJoin(g, { seat: ANA, restore: true }))).toEqual([
      422,
      'rejected',
      { reason: 'seat_taken' },
    ]);
    expect(await dumpAll()).toEqual(before);
  });

  it('comes back also for a phone that still has its place, which keeps its date', async () => {
    const { g } = await shared();
    const phone = await visitor(g, BO);
    await run('UPDATE guest_grants SET created_at = 7 WHERE device_id = ?1', phone.device);
    await putAway(g);
    await join(g, { seat: BO, restore: true }, phone);
    expect((await stored(g)).group).toMatchObject({ deleted_at: null });
    expect(await grantOf(phone, g)).toMatchObject({ seat_id: BO, created_at: 7 });
  });

  it('comes back for an account that has a name in it, as that name and nothing else', async () => {
    const { g, ana } = await shared();
    await putAway(g);
    const before = await dumpAll();
    expect(await problemOf(await askJoin(g, { seat: ANA }, ana.cookie))).toEqual([409, 'conflict']);
    expect(await dumpAll()).toEqual(before);
    // Whatever it picks, it is who it is, and no phone is new.
    const { seat } = await join(g, { ...asNew('Eve'), restore: true }, ana);
    expect(seat).toBe(ANA);
    const after = await stored(g);
    expect(after.group).toMatchObject({ deleted_at: null, purge_after: null });
    expect(after.seats).toHaveLength(4);
    expect(await opsFrom(g, 8)).toMatchObject([
      { kind: 'group.restore', actor_seat_id: ANA, actor_kind: 'account' },
    ]);
    expect(await grantOf(ana, g)).toBeUndefined();
    expect((await dumpAll()).counters).toEqual(before.counters);
    checkRows(after);
    expect(rowIn(await sync(ana), g)).toMatchObject({
      seat: ANA,
      via: 'account',
      deleted_at: null,
    });
  });

  it('comes back once for two phones at once', async () => {
    const { g } = await shared();
    await putAway(g);
    const both = [askJoin(g, { seat: BO, restore: true }), askJoin(g, { seat: CY, restore: true })];
    expect((await Promise.all(both)).map(({ status }) => status)).toEqual([200, 200]);
    expect((await opsFrom(g, 8)).map(({ kind }) => kind)).toEqual([
      'group.restore',
      'device.join',
      'device.join',
    ]);
    checkRows(await stored(g));
  });

  it('does not come back once it is being erased, also when that starts meanwhile', async () => {
    const { g } = await shared();
    await putAway(g);
    const erase = (): Promise<unknown> => run('UPDATE groups SET purging_at = 5 WHERE id = ?1', g);
    given({ db: new CountingDb(interrupted(erase, 1)) });
    expect(await problemOf(await askJoin(g, { seat: BO, restore: true }))).toEqual([
      404,
      'not_found',
    ]);
    expect((await stored(g)).group).toMatchObject({ deleted_at: TEST_EPOCH - DAY, head_seq: 7 });
    expect(await jobsOf(g)).toHaveLength(1);
  });
});

describe('any other group', () => {
  it('is not brought back when a member deleted it, asked for or not', async () => {
    const { g, ana } = await shared();
    await apply(ana, [op('group.delete', { g, b: 1 })]);
    const { groups, jobs, ops } = await dumpAll();
    for (const restore of [true, false])
      expect(await problemOf(await askJoin(g, { seat: BO, restore }))).toEqual([404, 'not_found']);
    expect(await dumpAll()).toMatchObject({ groups, jobs, ops });
  });

  it('is not restored when it is not deleted', async () => {
    const { g } = await shared();
    await join(g, { seat: BO, restore: true });
    expect((await opsFrom(g, 7)).map(({ kind }) => kind)).toEqual(['device.join']);
  });
});
