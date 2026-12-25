import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deviceAlias } from '../../src/auth/alias';
import { sha256 } from '../../src/auth/keys';
import { BUDGETS } from '../../src/budgets';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import { Usage } from '../../src/mw/usage';
import { apply, interrupted, person, stored, visitor, type Who } from '../helpers/apply';
import { dumpAll, ledger } from '../helpers/db';
import { keepingUsage, recordingDb } from '../helpers/fakes';
import {
  ANA,
  asNew,
  askJoin,
  BO,
  bystander,
  cookieOf,
  CY,
  DAY,
  DI,
  grantOf,
  join,
  newId,
  opsFrom,
  putAway,
  run,
  shared,
  shutLinks,
  WRONG,
} from '../helpers/join';
import { adds, op, renames, restores, seatNo, SECRET } from '../helpers/plan';
import { call, problemOf } from '../helpers/request';
import { checkRows } from '../helpers/story';
import { given, log, rowIn, sync } from '../helpers/sync';
import { makeDevice, tagOf } from '../helpers/world';

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** The status, the code and the reason of a refusal. */
const refusal = async (response: Response): Promise<unknown[]> => {
  expect(cookieOf(response)).toBeNull();
  return problemOf(response);
};

/** The refusal of one name. */
const no = (reason: string): unknown[] => [422, 'rejected', { reason }];

/** The number of a counter, of all its days together. */
async function counter(bucket: string): Promise<number> {
  const { counters } = await dumpAll();
  const rows = counters.filter((row) => row['bucket'] === bucket);
  return rows.reduce((sum, { n }) => sum + (n as number), 0);
}

/** Sets the counter of a day that starts at the tests' time. */
const setCounter = (bucket: string, n: number, start = TEST_EPOCH): Promise<unknown> =>
  run(
    `INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (bucket, window_start) DO UPDATE SET n = excluded.n`,
    bucket,
    start,
    n,
    start + DAY,
  );

describe('a phone that joins for the first time', () => {
  it('becomes a guest with a name, a place and a cookie', async () => {
    const { g } = await shared();
    const response = await askJoin(g, { seat: BO });
    expect(response.status).toBe(200);
    const cookie = cookieOf(response) ?? '';
    const me = { account: null, tag: await tagOf(cookie.split('.')[0] ?? '') };
    expect(await response.json()).toEqual({ group: g, seat: BO, me });
    expect(cookie).toMatch(/^[\w-]{22}\.[\w-]{43}$/);
    expect(response.headers.get('set-cookie')).toMatch(
      /; Max-Age=7776000; HttpOnly; SameSite=Strict$/,
    );

    const [device = '', secret = ''] = cookie.split('.');
    const { devices } = await dumpAll();
    const row = devices.find(({ id }) => id === device);
    expect(row).toMatchObject({
      kind: 'guest',
      account_id: null,
      session_epoch: null,
      auth_at: null,
      label: 'Safari on iPhone',
      locale: 'en-US',
      created_at: TEST_EPOCH,
      last_seen_at: TEST_EPOCH,
      expires_at: TEST_EPOCH + 90 * DAY,
      revoked_at: null,
      push_endpoint: null,
      ops_n: 0,
      ops_bytes: 0,
    });
    expect(row?.['secret_hash']).toEqual([...(await sha256(secret))]);
    const phone: Who = { device, account: null, cookie };
    expect(await grantOf(phone, g)).toEqual({
      device_id: device,
      group_id: g,
      seat_id: BO,
      link_epoch: 1,
      notify: null,
      created_at: TEST_EPOCH,
      revoked_at: null,
    });
    expect(await opsFrom(g, 7)).toMatchObject([
      {
        seq: 7,
        kind: 'device.join',
        entity_kind: 'event',
        entity_id: g,
        rev: 0,
        prev_seq: null,
        actor_seat_id: BO,
        actor_kind: 'guest',
        device_id: await deviceAlias(g, device),
        state: `{"s":"${BO}","n":0}`,
        client_at: null,
        created_at: TEST_EPOCH,
      },
    ]);
    checkRows(await stored(g));
    const reply = await sync(phone, { cursors: { [g]: 6 } });
    expect(rowIn(reply, g)).toMatchObject({ seat: BO, via: 'guest', head_seq: 7 });
    expect(reply.ops.map(({ kind }) => kind)).toEqual(['device.join']);
  });

  it('can bring a name of its own, which two ops tell', async () => {
    const { g } = await shared();
    const { seat, phone } = await join(g, asNew('  Zoe\u{308}   Lee '));
    expect(seat).toMatch(/^[0-9a-hjkmnp-tv-z]{10}$/);
    expect(await opsFrom(g, 7)).toMatchObject([
      {
        kind: 'seat.add',
        entity_id: seat,
        rev: 1,
        actor_seat_id: seat,
        actor_kind: 'guest',
        state: '{"name":"Zo\u{EB} Lee","st":"active"}',
      },
      { kind: 'device.join', actor_seat_id: seat, state: `{"s":"${seat}","n":1}` },
    ]);
    checkRows(await stored(g));
    expect(await grantOf(phone, g)).toMatchObject({ seat_id: seat });
    expect((await stored(g)).seats.find(({ id }) => id === seat)).toMatchObject({
      name: 'Zo\u{EB} Lee',
      account_id: null,
      status: 'active',
    });
  });

  it('gets a phone of its own when its old session is over', async () => {
    const { g } = await shared();
    const revoked = await makeDevice({ revokedAt: 5 });
    const expired = await makeDevice({ expiresAt: TEST_EPOCH });
    for (const { id, cookie } of [revoked, expired]) {
      const response = await askJoin(g, { seat: BO }, cookie);
      expect(response.status).toBe(200);
      const [device] = (cookieOf(response) ?? '').split('.');
      expect(device).toHaveLength(22);
      expect(device).not.toBe(id);
      expect(await grantOf({ device: id, account: null, cookie }, g)).toBeUndefined();
    }
  });

  it('shares a name with another phone', async () => {
    const { g } = await shared();
    const first = await join(g, { seat: BO });
    const second = await join(g, { seat: BO });
    expect(second.phone.device).not.toBe(first.phone.device);
    for (const { phone } of [first, second])
      expect(rowIn(await sync(phone), g)).toMatchObject({ seat: BO });
  });
});

describe('a name that cannot be picked', () => {
  it('is one that an account claimed, that left or that never was', async () => {
    const { g } = await shared();
    await run("UPDATE seats SET status = 'removed' WHERE group_id = ?1 AND id = ?2", g, CY);
    await run(
      "UPDATE seats SET status = 'merged', merged_into = ?3 WHERE group_id = ?1 AND id = ?2",
      g,
      DI,
      BO,
    );
    const before = await dumpAll();
    for (const [seat, reason] of [
      [ANA, 'seat_taken'],
      [CY, 'seat_inactive'],
      [DI, 'seat_inactive'],
      [seatNo(9), 'seat_inactive'],
    ] as const)
      expect(await refusal(await askJoin(g, { seat })), seat).toEqual(no(reason));
    expect(await dumpAll()).toEqual(before);
  });

  it('stays taken after a guest tried to bring back what it was before the claim', async () => {
    const { g } = await shared();
    const { phone } = await join(g, { seat: BO });
    await run(
      `UPDATE ops SET state = '{"name":"Anna","st":"active"}' WHERE group_id = ?1 AND seq = 2`,
      g,
    );
    const { results } = await sync(phone, { ops: [{ ...restores('seat', ANA, 2, 2), g }] });
    expect(results).toMatchObject([{ status: 403 }]);
    for (const cookie of [undefined, phone.cookie])
      expect(await refusal(await askJoin(g, { seat: ANA }, cookie))).toEqual(no('seat_taken'));
  });

  it.each([
    [asNew(' \u{200B} '), 422, 'name_invalid'],
    [asNew('x'.repeat(41)), 422, 'name_invalid'],
    [{ newSeat: { id: seatNo(9), name: 7 } }, 422, 'name_invalid'],
    [{ newSeat: 'Eve' }, 400, 'invalid'],
    [{ newSeat: { name: 'Eve' } }, 400, 'invalid'],
    [{ newSeat: { id: 'eve', name: 'Eve' } }, 400, 'invalid'],
    [{}, 400, 'invalid'],
    [{ seat: BO, ...asNew('Bo') }, 400, 'invalid'],
    [{ seat: 'nobody' }, 400, 'invalid'],
    [{ seat: BO, actor_kind: 'account' }, 400, 'invalid'],
    [{ seat: BO, locale: 'x' }, 400, 'invalid'],
  ])('is not in %j', async (body, status, code) => {
    const { g } = await shared();
    expect((await refusal(await askJoin(g, body))).slice(0, 2)).toEqual([status, code]);
  });

  it('is a new one where 150 count; the listed ones stay open', async () => {
    const { g, ana } = await shared();
    const more = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => adds(seatNo(from + i), `P${from + i}`, { g }));
    for (const [from, to] of [
      [4, 54],
      [54, 104],
      [104, 149],
    ] as const)
      await apply(ana, more(from, to));
    const guest = await visitor(g, BO);
    await join(g, asNew('Last'));
    const before = await dumpAll();
    for (const cookie of [undefined, guest.cookie])
      expect(await refusal(await askJoin(g, asNew('Eve'), cookie))).toEqual(no('seat_cap'));
    expect(await dumpAll()).toEqual(before);
    await join(g, { seat: CY });
    // Neither may the phone of an account whose place comes from the link; the group's own people may.
    const friend = await person('Fay');
    expect(await refusal(await askJoin(g, asNew('Fay'), friend.cookie))).toEqual(no('seat_cap'));
    expect((await apply(ana, [adds(seatNo(149), 'Fay', { g })])).results).toMatchObject([
      { status: 200 },
    ]);
  });
});

describe('a join with a new name that is sent again', () => {
  const EVE = { id: seatNo(20), name: 'Eve' };
  const LISTED = { newSeat: EVE };
  /** The names of a group with the id that the phone made. */
  const madeOf = async (g: string): Promise<unknown[]> =>
    (await stored(g)).seats.filter(({ id }) => id === EVE.id);

  it('adds the name once for a phone that never heard the answer, and gives it a place each time', async () => {
    const { g } = await shared();
    // Without a cookie, because the answer that carried it was lost.
    const phones = [];
    for (let i = 0; i < 3; i += 1) phones.push(await join(g, LISTED));
    expect(phones.map(({ seat }) => seat)).toEqual([EVE.id, EVE.id, EVE.id]);
    expect(new Set(phones.map(({ phone }) => phone.device)).size).toBe(3);
    for (const { phone } of phones)
      expect(await grantOf(phone, g)).toMatchObject({ seat_id: EVE.id, revoked_at: null });
    expect(await madeOf(g)).toMatchObject([{ name: 'Eve', status: 'active', rev: 1 }]);
    expect((await opsFrom(g, 7)).map(({ kind, state }) => [kind, state])).toEqual([
      ['seat.add', '{"name":"Eve","st":"active"}'],
      ['device.join', `{"s":"${EVE.id}","n":1}`],
      ['device.join', `{"s":"${EVE.id}","n":0}`],
      ['device.join', `{"s":"${EVE.id}","n":0}`],
    ]);
    checkRows(await stored(g));
  });

  it('adds it once when both arrive at the same moment', async () => {
    const { g } = await shared();
    const both = await Promise.all([askJoin(g, LISTED), askJoin(g, LISTED)]);
    expect(both.map(({ status }) => status)).toEqual([200, 200]);
    expect((await opsFrom(g, 7)).filter(({ kind }) => kind === 'seat.add')).toHaveLength(1);
    checkRows(await stored(g));
  });

  it('is nothing to do for a phone that has a session', async () => {
    const { g } = await shared();
    const { phone } = await join(g, LISTED);
    const before = await dumpAll();
    expect((await join(g, LISTED, phone)).seat).toBe(EVE.id);
    expect(await dumpAll()).toEqual(before);
  });

  it('takes the name as it is by now, whatever it is called', async () => {
    const { g, ana } = await shared();
    await join(g, LISTED);
    await apply(ana, [renames(EVE.id, 1, { name: 'Evelyn' }, { g })]);
    expect((await join(g, LISTED)).seat).toBe(EVE.id);
    expect(await madeOf(g)).toMatchObject([{ name: 'Evelyn', rev: 2 }]);
  });

  it('is refused as a listed name would be when it was claimed or removed since', async () => {
    const { g, ana } = await shared();
    await join(g, LISTED);
    const set = 'UPDATE seats SET account_id = ?3, status = ?4 WHERE group_id = ?1 AND id = ?2';
    for (const [account, status, reason] of [
      [ana.account, 'active', 'seat_taken'],
      [null, 'removed', 'seat_inactive'],
      [null, 'merged', 'seat_inactive'],
    ] as const) {
      await run(set, g, EVE.id, account, status);
      const before = await dumpAll();
      expect(await refusal(await askJoin(g, LISTED))).toEqual(no(reason));
      expect(await dumpAll()).toEqual(before);
    }
  });

  it('counts the ids of a group by itself, as adding a name does', async () => {
    const [{ g, ana }, { g: other }] = [await shared(), await shared()];
    await join(other, LISTED);
    expect((await join(g, LISTED)).seat).toBe(EVE.id);
    expect(await madeOf(other)).toHaveLength(1);
    const { g: third, ana: cleo } = await shared();
    expect((await apply(cleo, [adds(EVE.id, 'Al', { g: third })])).results).toMatchObject([
      { status: 200 },
    ]);
    // An id that this group has is refused there, and a join takes the name that has it.
    expect((await apply(ana, [adds(EVE.id, 'Al', { g })])).results).toMatchObject([
      { status: 422, reason: 'id_taken' },
    ]);
  });

  it('brings a group back once, and joins it after that', async () => {
    const { g } = await shared();
    await putAway(g);
    for (let i = 0; i < 2; i += 1)
      expect((await join(g, { ...LISTED, restore: true })).seat).toBe(EVE.id);
    expect((await opsFrom(g, 8)).map(({ kind }) => kind)).toEqual([
      'group.restore',
      'seat.add',
      'device.join',
      'device.join',
    ]);
  });
});

describe('a phone that joins again', () => {
  it('writes nothing for the name it holds, by its id or by its name', async () => {
    const { g } = await shared();
    const { phone } = await join(g, { seat: BO });
    const own = await join(g, asNew('Eve'));
    const before = await dumpAll();
    expect((await join(g, { seat: BO }, phone)).seat).toBe(BO);
    expect((await join(g, asNew(' Eve '), own.phone)).seat).toBe(own.seat);
    expect(await dumpAll()).toEqual(before);
    expect(log.requests.slice(-2).map(({ rw }) => rw)).toEqual([0, 0]);
  });

  it('gets the claimed name of its account, whatever it picks, and nothing is written', async () => {
    const { g, ana } = await shared();
    const before = await dumpAll();
    for (const body of [{ seat: ANA }, { seat: BO }, asNew('Ana')])
      expect((await join(g, body, ana)).seat).toBe(ANA);
    expect(await dumpAll()).toEqual(before);
  });

  it('holds no name that was removed or that somebody claimed since', async () => {
    const { g, ana } = await shared();
    const bo = await person('Bo');
    const [first, second] = [await join(g, { seat: BO }), await join(g, { seat: CY })];
    await run(
      'UPDATE seats SET account_id = ?3 WHERE group_id = ?1 AND id = ?2',
      g,
      BO,
      bo.account,
    );
    await run(
      "UPDATE seats SET status = 'removed' WHERE group_id = ?1 AND id IN (?2, ?3)",
      g,
      CY,
      ANA,
    );
    for (const [body, { phone }, reason] of [
      [{ seat: BO }, first, 'seat_taken'],
      [{ seat: CY }, second, 'seat_inactive'],
    ] as const)
      expect(await refusal(await askJoin(g, body, phone.cookie))).toEqual(no(reason));
    // The name of Ana's account is gone too: she comes back as a guest, or not at all.
    expect(await refusal(await askJoin(g, { seat: ANA }, ana.cookie))).toEqual(no('seat_inactive'));
    expect((await join(g, { seat: DI }, ana)).seat).toBe(DI);
    expect(rowIn(await sync(ana), g)).toMatchObject({ seat: DI, via: 'guest' });
  });

  it('keeps its session and only gains a place, as a guest also with an account', async () => {
    const { g } = await shared();
    const [guest, friend] = [await bystander(), await person('Fay')];
    const { devices } = await dumpAll();
    await join(g, { seat: BO }, guest);
    await join(g, { seat: CY }, friend);
    expect((await dumpAll()).devices).toEqual(devices);
    expect(await opsFrom(g, 7)).toMatchObject([
      { kind: 'device.join', actor_seat_id: BO, actor_kind: 'guest' },
      { kind: 'device.join', actor_seat_id: CY, actor_kind: 'guest' },
    ]);
    // No name of the group became the account's.
    expect((await stored(g)).seats.map(({ account_id }) => account_id === null)).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect(rowIn(await sync(friend), g)).toMatchObject({ seat: CY, via: 'guest' });
  });

  it('keeps its date and its settings with the same name, and starts anew with another', async () => {
    const { g } = await shared();
    const { phone } = await join(g, { seat: BO });
    const settings = `UPDATE guest_grants SET notify = '{"n":1}' WHERE device_id = ?1`;
    await run(settings, phone.device);
    await run('UPDATE guest_grants SET revoked_at = 9 WHERE device_id = ?1', phone.device);
    given({}, TEST_EPOCH + DAY);
    await join(g, { seat: BO }, phone);
    expect(await grantOf(phone, g)).toMatchObject({
      seat_id: BO,
      created_at: TEST_EPOCH,
      notify: '{"n":1}',
      revoked_at: null,
    });
    given({}, TEST_EPOCH + 2 * DAY);
    await join(g, { seat: CY }, phone);
    const moved = { seat_id: CY, created_at: TEST_EPOCH + 2 * DAY, notify: null };
    expect(await grantOf(phone, g)).toMatchObject(moved);
    // Back at the first name it is as new there as anyone.
    given({}, TEST_EPOCH + 3 * DAY);
    await join(g, { seat: BO }, phone);
    expect(await grantOf(phone, g)).toMatchObject({ created_at: TEST_EPOCH + 3 * DAY });
    const { guest_grants } = await dumpAll();
    expect(guest_grants.filter(({ device_id }) => device_id === phone.device)).toHaveLength(1);
  });

  it('comes back after the link was reset, by the new link only', async () => {
    const { g, ana } = await shared();
    const { phone } = await join(g, { seat: BO });
    const next = 'B'.repeat(22);
    await apply(ana, [op('link.reset', { g, link: { from: SECRET, to: next } })]);
    expect((await refusal(await askJoin(g, { seat: BO }, phone.cookie)))[0]).toBe(404);
    expect((await sync(phone)).groups).toEqual([]);
    await join(g, { seat: BO, secret: next }, phone);
    expect(await grantOf(phone, g)).toMatchObject({ link_epoch: 2, created_at: TEST_EPOCH });
    expect((await sync(phone)).groups).toHaveLength(1);
  });
});

describe('a link that does not open', () => {
  it('has one answer and one cost for a join too, with a session and without', async () => {
    const links = await shutLinks();
    await askJoin(newId(), { seat: BO });
    const { cookie } = await bystander();
    for (const from of [undefined, cookie]) {
      const all: unknown[] = [];
      for (const { g, secret, why } of links)
        for (const body of why === 'wrong secret'
          ? [{ seat: BO }, { seat: ANA }]
          : [{ seat: BO }]) {
          await run('DELETE FROM counters');
          const db = recordingDb(ledger());
          given({ db: new CountingDb(db) });
          const response = await askJoin(g, { ...body, secret, restore: true }, from);
          const answer = [response.status, [...response.headers], await response.text()];
          all.push([answer, db.calls.map((stmts) => stmts.map(({ sql }) => sql))]);
        }
      expect(all[0]).toMatchObject([{ 0: 404 }, { length: from === undefined ? 2 : 4 }]);
      for (const each of all) expect(each).toEqual(all[0]);
    }
  });

  it('is refused 10 times a day for a phone, then as too many; a good link still works', async () => {
    const { g } = await shared();
    const phone = await bystander();
    const usage = keepingUsage();
    given({ usage });
    for (let i = 0; i < 10; i += 1)
      expect(await refusal(await askJoin(g, { seat: BO, secret: WRONG }, phone.cookie))).toEqual([
        404,
        'not_found',
      ]);
    const late = await askJoin(newId(), { seat: BO }, phone.cookie);
    expect(late.headers.get('retry-after')).toBe('86400');
    expect(await refusal(late)).toEqual([429, 'rate_limited']);
    expect(usage.take()['join_fail']).toBe(11);
    expect(await counter(`join_fail:${phone.device}`)).toBe(10);
    // Without a session there is nothing to count it by.
    const { counters } = await dumpAll();
    expect(await refusal(await askJoin(g, { seat: BO, secret: WRONG }))).toEqual([
      404,
      'not_found',
    ]);
    expect(usage.take()['join_fail']).toBe(1);
    expect((await dumpAll()).counters).toEqual(counters);
    await join(g, { seat: BO }, phone);
    expect(await counter(`join_fail:${phone.device}`)).toBe(10);
  });

  it('is counted for a wrong link only', async () => {
    const { g } = await shared();
    const phone = await bystander();
    const usage = new Usage();
    given({ usage });
    await askJoin(g, { seat: ANA }, phone.cookie);
    expect(usage.take()).not.toHaveProperty('join_fail');
    expect(await counter(`join_fail:${phone.device}`)).toBe(0);
  });
});

describe('how many may join', () => {
  /** The bucket that counts the new phones of a group since an account last reset its link. */
  const joins = (g: string, epoch = 0): string => `join:${g}:${epoch}`;

  it('is 30 new phones a day for a group; whoever has their name already does not count', async () => {
    const { g, ana } = await shared();
    const usage = keepingUsage();
    given({ usage });
    const { phone } = await join(g, { seat: BO });
    expect(await counter(joins(g))).toBe(1);
    await setCounter(joins(g), 29);
    await join(g, { seat: BO });
    expect(usage.take()).toMatchObject({ join: 2, ops: 2 });
    const before = await dumpAll();
    const late = await askJoin(g, { seat: BO });
    expect(late.headers.get('retry-after')).toBe('86400');
    expect(await refusal(late)).toEqual([429, 'rate_limited']);
    expect(usage.take()).toMatchObject({ join_cap: 1 });
    await join(g, { seat: BO }, phone);
    await join(g, { seat: BO }, ana);
    expect(usage.take()).not.toHaveProperty('join');
    // The refusal wrote nothing but the alert to the owner. This counts on the order of the file: no test
    // before this one may leave such an alert, or it is in what was there before.
    const { jobs, ...others } = await dumpAll();
    expect({ ...others, jobs: jobs.filter(({ kind }) => kind !== 'owner_alert') }).toEqual(before);
    given({}, TEST_EPOCH + DAY);
    await join(g, { seat: BO });
  });

  it('starts anew when an account resets the link, and a phone that was there before never takes one', async () => {
    const { g, ana } = await shared();
    const { phone } = await join(g, { seat: BO });
    await setCounter(joins(g), 30);
    expect(await refusal(await askJoin(g, { seat: BO }))).toEqual([429, 'rate_limited']);
    // Another name, with the link still full.
    await join(g, { seat: CY }, phone);
    const next = 'B'.repeat(22);
    await apply(ana, [op('link.reset', { g, link: { from: SECRET, to: next } })]);
    await join(g, { seat: BO, secret: next });
    await setCounter(joins(g, 2), 30);
    expect(await refusal(await askJoin(g, { seat: BO, secret: next }))).toEqual([
      429,
      'rate_limited',
    ]);
    // The place of the first phone ended with the old link.
    await join(g, { seat: BO, secret: next }, phone);
    expect([await counter(joins(g)), await counter(joins(g, 2))]).toEqual([30, 30]);
    expect(await counter(`rejoin:${g}:${phone.device}`)).toBe(2);
  });

  it('does not start anew when a guest resets the link: a leaked one lets in 30 phones a day', async () => {
    const { g, ana } = await shared();
    // Whoever holds the link takes all places, resets it to one of their own, and goes on with that.
    let [secret, phones, made] = [SECRET, 0, 0];
    const reset = async (who: Who): Promise<void> => {
      made += 1;
      const to = `${'L'.repeat(18)}${made.toString().padStart(4, '0')}`;
      const { results } = await sync(who, {
        ops: [op('link.reset', { g, link: { from: secret, to } })],
      });
      expect(results).toMatchObject([{ status: 200 }]);
      secret = to;
    };
    const joinAll = async (): Promise<Who | null> => {
      let last: Who | null = null;
      for (;;) {
        const response = await askJoin(g, { seat: BO, secret });
        if (response.status !== 200) {
          expect(await refusal(response)).toEqual([429, 'rate_limited']);
          return last;
        }
        const cookie = cookieOf(response) ?? '';
        last = { device: cookie.split('.')[0] ?? '', account: null, cookie };
        phones += 1;
      }
    };
    const first = (await joinAll()) as Who;
    expect(phones).toBe(30);
    await reset(first);
    expect(await joinAll()).toBeNull();
    expect(phones).toBe(30);
    // Who was there comes back by the new link, and still opens it for nobody else.
    await join(g, { seat: BO, secret }, first);
    await reset(first);
    expect(await joinAll()).toBeNull();
    await reset(ana);
    const other = (await joinAll()) as Who;
    expect(phones).toBe(60);
    // Nor does a guest's reset go back to an older count.
    await reset(other);
    expect(await joinAll()).toBeNull();
    given({}, TEST_EPOCH + DAY);
    await join(g, { seat: BO, secret });
  });

  it('is 10 a day for a phone that was there before, in each group', async () => {
    const [{ g }, { g: other }] = [await shared(), await shared()];
    const { phone } = await join(g, { seat: BO });
    await join(other, { seat: BO }, phone);
    const usage = new Usage();
    given({ usage });
    for (let i = 0; i < 10; i += 1) await join(g, { seat: i % 2 === 0 ? CY : BO }, phone);
    usage.take();
    const before = await dumpAll();
    const late = await askJoin(g, { seat: CY }, phone.cookie);
    expect(late.headers.get('retry-after')).toBe('86400');
    expect(await refusal(late)).toEqual([429, 'rate_limited']);
    // The group is not full, so nobody is told that it is.
    expect(usage.take()).not.toHaveProperty('join_cap');
    // The name it has is still its own.
    await join(g, { seat: BO }, phone);
    expect(await dumpAll()).toEqual(before);
    await join(other, { seat: CY }, phone);
  });

  it('says in whole seconds how long that is, never too few', async () => {
    const { g } = await shared();
    given({}, TEST_EPOCH + 5 * 3_600_000 + 250);
    await setCounter(joins(g), 30);
    const late = await askJoin(g, { seat: BO });
    expect(late.status).toBe(429);
    expect(late.headers.get('retry-after')).toBe(String(19 * 3_600));
  });

  it('does not take one of the 30 for a join that is refused', async () => {
    const { g } = await shared();
    await askJoin(g, { seat: ANA });
    await askJoin(g, { seat: BO, secret: WRONG });
    expect(await counter(joins(g))).toBe(0);
  });
});

describe('a join while others write', () => {
  /** Uses a ledger in which something happens right before each batch that writes. */
  const meanwhile = (before: () => Promise<unknown>, times = 1): void =>
    given({ db: new CountingDb(interrupted(before, times)) });

  it('lands together with another one', async () => {
    const { g } = await shared();
    const [first, second] = await Promise.all([askJoin(g, { seat: BO }), askJoin(g, asNew('Eve'))]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const { ops, seats } = await stored(g);
    expect(ops.slice(6).filter(({ kind }) => kind === 'device.join')).toHaveLength(2);
    expect(seats).toHaveLength(5);
    checkRows(await stored(g));
  });

  it('is planned once more after a change of the group, and takes one of the 30', async () => {
    const { g, ana } = await shared();
    meanwhile(() => apply(ana, [renames(CY, 1, { name: 'Cyn' }, { g })]));
    const { phone } = await join(g, asNew('Eve'));
    expect((await opsFrom(g, 7)).map(({ kind }) => kind)).toEqual([
      'seat.set',
      'seat.add',
      'device.join',
    ]);
    expect(await counter(`join:${g}:0`)).toBe(1);
    const { devices } = await dumpAll();
    expect(devices.filter(({ id }) => id === phone.device)).toHaveLength(1);
  });

  it('is refused when what it was planned on is no longer so', async () => {
    const claimed = await shared();
    meanwhile(async () => {
      await run(
        'UPDATE seats SET account_id = ?3 WHERE group_id = ?1 AND id = ?2',
        claimed.g,
        BO,
        claimed.ana.account,
      );
      await run('UPDATE groups SET head_seq = head_seq + 1 WHERE id = ?1', claimed.g);
    });
    expect(await refusal(await askJoin(claimed.g, { seat: BO }))).toEqual(no('seat_taken'));

    const changed = await shared();
    const link = { from: SECRET, to: 'B'.repeat(22) };
    meanwhile(() => apply(changed.ana, [op('link.set', { g: changed.g, link })]));
    expect(await refusal(await askJoin(changed.g, { seat: BO }))).toEqual([404, 'not_found']);

    const deleted = await shared();
    meanwhile(() => apply(deleted.ana, [op('group.delete', { g: deleted.g, b: 1 })]));
    expect(await refusal(await askJoin(deleted.g, { seat: BO }))).toEqual([404, 'not_found']);

    const erased = await shared();
    meanwhile(() => run('UPDATE groups SET purging_at = 5 WHERE id = ?1', erased.g));
    expect(await refusal(await askJoin(erased.g, { seat: BO }))).toEqual([404, 'not_found']);

    const { guest_grants } = await dumpAll();
    for (const { g } of [claimed, changed, deleted, erased])
      expect(guest_grants.filter(({ group_id }) => group_id === g)).toEqual([]);
  });

  it('is told to come back after two changes, without a phone or a cookie', async () => {
    const { g, ana } = await shared();
    let n = 10;
    const usage = new Usage();
    const { devices, guest_grants } = await dumpAll();
    given({
      usage,
      db: new CountingDb(interrupted(() => apply(ana, [adds(seatNo((n += 1)), 'Eve', { g })]), 2)),
    });
    expect(await refusal(await askJoin(g, { seat: BO }))).toEqual([409, 'busy']);
    expect(log.errors).toEqual([{ rid: '', name: 'InternalError', code: 'stale_guard' }]);
    const after = await dumpAll();
    expect(after.devices.map(({ id }) => id)).toEqual(devices.map(({ id }) => id));
    expect(after.guest_grants).toEqual(guest_grants);
    expect(usage.take()).not.toHaveProperty('join');
  });
});

describe('the week after a reset', () => {
  /** The bucket that counts the phones that are new in it. The account's reset made the second link. */
  const fresh = (g: string, epoch = 2): string => `newjoin:${g}:${epoch}`;
  const next = 'B'.repeat(22);
  /** A group whose link was just reset, and a phone that had a place before. */
  async function reset(): Promise<{ g: string; phone: Who }> {
    const { g, ana } = await shared();
    const { phone } = await join(g, { seat: BO });
    await apply(ana, [op('link.reset', { g, link: { from: SECRET, to: next } })]);
    return { g, phone };
  }

  it('counts the phones that were never there, and tells of more than 5 a day', async () => {
    const { g, phone } = await reset();
    const usage = new Usage();
    given({ usage });
    await join(g, { seat: BO, secret: next }, phone);
    expect(await counter(fresh(g))).toBe(0);
    for (let i = 0; i < 4; i += 1) await join(g, { seat: BO, secret: next });
    await join(g, { seat: BO, secret: next }, await bystander());
    expect(await counter(fresh(g))).toBe(5);
    expect(usage.take()).not.toHaveProperty('join_after_reset');
    for (let i = 0; i < 2; i += 1) await join(g, { seat: BO, secret: next });
    expect(usage.take()['join_after_reset']).toBe(2);
    given({ usage }, TEST_EPOCH + DAY);
    await join(g, { seat: BO, secret: next });
    expect(usage.take()).not.toHaveProperty('join_after_reset');
  });

  it('does not count a phone whose place had ended, and counts by the day, not the hour', async () => {
    const { g, phone } = await reset();
    await run('UPDATE guest_grants SET revoked_at = 5 WHERE device_id = ?1', phone.device);
    await join(g, { seat: BO, secret: next }, phone);
    expect(await counter(fresh(g))).toBe(0);
    for (const hour of [5, 6]) {
      given({}, TEST_EPOCH + hour * 3_600_000);
      await join(g, { seat: BO, secret: next });
    }
    const { counters } = await dumpAll();
    expect(counters.filter(({ bucket }) => bucket === fresh(g))).toMatchObject([
      { window_start: TEST_EPOCH, n: 2, expires_at: TEST_EPOCH + DAY },
    ]);
  });

  it('ends after 7 days, also when the watch was not swept yet', async () => {
    const { g } = await reset();
    given({}, TEST_EPOCH + 7 * DAY - 1);
    await join(g, { seat: BO, secret: next });
    expect(await counter(fresh(g))).toBe(1);
    given({}, TEST_EPOCH + 7 * DAY);
    await join(g, { seat: BO, secret: next });
    expect(await counter(fresh(g))).toBe(1);
  });

  it('counts nothing in a group whose link was not reset', async () => {
    const { g } = await shared();
    await join(g, { seat: BO });
    expect(await counter(fresh(g, 0))).toBe(0);
  });
});

describe('what a join costs', () => {
  it('is a few rows when it is refused, however many names the group has', async () => {
    const { g } = await shared();
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 4 UNION ALL SELECT i + 1 FROM n WHERE i < 199)
      INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
      SELECT ?1, printf('s%09d', i), 'Name ' || i, 'active', 1, 1, 'made-' || i, 1 FROM n`,
      g,
    );
    const { phone } = await join(g, { seat: BO });
    const read = (): number => (log.requests.at(-1)?.rr ?? 999) - (log.requests.at(-1)?.rw ?? 0);
    // No joins are left today, the name is taken, or the phone came back too often.
    await setCounter(`join:${g}:0`, 30);
    expect(await refusal(await askJoin(g, { seat: BO }))).toEqual([429, 'rate_limited']);
    const full = read();
    expect(await refusal(await askJoin(g, { seat: ANA }))).toEqual(no('seat_taken'));
    const taken = read();
    await setCounter(`rejoin:${g}:${phone.device}`, 10);
    expect(await refusal(await askJoin(g, { seat: CY }, phone.cookie))).toEqual([
      429,
      'rate_limited',
    ]);
    expect([full, taken, read()].filter((rows) => rows > 12)).toEqual([]);
    // A link that does not open costs the same few rows whatever the group.
    await askJoin(g, { seat: BO, secret: WRONG });
    expect(read()).toBeLessThanOrEqual(4);
  });

  it('reads none of the names that left, however many: neither a peek nor a join that is refused', async () => {
    const { g } = await shared();
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 4 UNION ALL SELECT i + 1 FROM n WHERE i < 1203)
      INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
      SELECT ?1, printf('s%09d', i), 'Name ' || i, CASE WHEN i < 200 THEN 'active' ELSE 'removed' END,
        1, 1, 'made-' || i, 1 FROM n`,
      g,
    );
    const read = (): number => (log.requests.at(-1)?.rr ?? 999) - (log.requests.at(-1)?.rw ?? 0);
    const reply = (await (
      await call('/api/join/peek', { method: 'POST', body: { group: g, secret: SECRET } })
    ).json()) as {
      seats: unknown[];
    };
    // Ana has an account, so her name is not one to pick.
    expect([reply.seats.length, read() <= 200 + 12 ? 'few' : read()]).toEqual([199, 'few']);
    await setCounter(`join:${g}:0`, 30);
    expect(await refusal(await askJoin(g, { seat: BO }))).toEqual([429, 'rate_limited']);
    const full = read();
    expect(await refusal(await askJoin(g, { seat: ANA }))).toEqual(no('seat_taken'));
    const taken = read();
    expect(await refusal(await askJoin(g, { seat: seatNo(900) }))).toEqual(no('seat_inactive'));
    const left = read();
    expect([full, taken, left].filter((rows) => rows > 12)).toEqual([]);
    given();
    expect(await refusal(await askJoin(g, asNew('Eve')))).toEqual(no('seat_cap'));
    expect(read()).toBeLessThanOrEqual(200 + 12);
  });

  it('counts for a new name those who left and still owe or are owed', async () => {
    const { g } = await shared();
    // 140 names are active, and 10 that were removed have a balance: 150 count, which is all a guest may fill.
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 4 UNION ALL SELECT i + 1 FROM n WHERE i < 149)
      INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
      SELECT ?1, printf('s%09d', i), 'Name ' || i, CASE WHEN i < 140 THEN 'active' ELSE 'removed' END,
        1, 1, 'made-' || i, 1 FROM n`,
      g,
    );
    const owing = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [seatNo(140 + i), i % 2 === 0 ? 5 : -5]),
    );
    await run('UPDATE groups SET balances = ?2 WHERE id = ?1', g, JSON.stringify({ USD: owing }));
    expect(await refusal(await askJoin(g, asNew('Eve')))).toEqual(no('seat_cap'));
    await run("UPDATE groups SET balances = '{}' WHERE id = ?1", g);
    expect((await askJoin(g, asNew('Eve'))).status).toBe(200);
  });

  it('stays in its budget, new and again', async () => {
    const { g } = await shared();
    await call('/api/health');
    const { phone } = await join(g, { seat: BO });
    const within = (scenario: string): void => {
      const budget = BUDGETS[`POST /api/join#${scenario}`];
      const { q, rr = 999, rw } = log.requests.at(-1) ?? {};
      expect([scenario, q, rw]).toEqual([scenario, budget?.queries, budget?.written]);
      expect(rr, scenario).toBeLessThanOrEqual(budget?.read ?? 0);
      expect(rr * 1.3, scenario).toBeGreaterThan(budget?.read ?? 0);
    };
    within('new');
    await join(g, { seat: BO }, phone);
    within('again');
    await join(g, asNew('Eve'));
    within('new-name');
    expect(JSON.stringify([log.requests, log.errors])).not.toMatch(
      new RegExp([g, SECRET, phone.device, 'Eve'].join('|')),
    );
  });
});
