import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { reply } from '../../src/mw/problem';
import { readMemberships, type Membership } from '../../src/mw/member';
import { defineRoute, type RouteDef } from '../../src/route';
import { memoryLogger } from '../helpers/fakes';
import { callRoutes } from '../helpers/request';
import { makeAccount, makeDevice, makeGrant, makeGroup, makeSeat } from '../helpers/world';

/** What the last handler saw. */
let member: Membership | null = null;
let all: Membership[] = [];

const ROUTES: readonly RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/api/probe/groups/:group',
    auth: 'member',
    body: null,
    limits: [],
    schema: null,
    handler: (ctx) => {
      member = ctx.member;
      return Promise.resolve(reply(ctx, { ok: true }));
    },
  }),
  defineRoute({
    method: 'GET',
    path: '/api/probe/open',
    auth: 'none',
    body: null,
    limits: [],
    schema: null,
    handler: async (ctx) => reply(ctx, { groups: await readMemberships(ctx) }),
  }),
  defineRoute({
    method: 'GET',
    path: '/api/probe/mine',
    auth: 'device',
    body: null,
    limits: [],
    schema: null,
    handler: async (ctx) => {
      all = await readMemberships(ctx);
      return reply(ctx, { ok: true });
    },
  }),
];

let log = memoryLogger();
beforeEach(() => {
  log = memoryLogger();
  member = null;
  all = [];
  overrideDeps({ log, clock: testClock(TEST_EPOCH) });
});
afterEach(() => overrideDeps(null));

/** Asks for one group. */
const ask = (cookie: string, group: string): Promise<Response> =>
  callRoutes(ROUTES, `/api/probe/groups/${group}`, { cookie });

/** The memberships of a caller, as group, seat and way in. */
async function mine(cookie: string): Promise<string[]> {
  await callRoutes(ROUTES, '/api/probe/mine', { cookie });
  return all.map(({ g, seatId, via }) => `${g} ${seatId} ${via}`).sort();
}

/** A guest with a name in a group, changed as a test says. */
async function guestOf(
  group: string,
  seat: Parameters<typeof makeSeat>[1] = {},
  grant: Parameters<typeof makeGrant>[3] = {},
): Promise<{ id: string; cookie: string; seat: string }> {
  const device = await makeDevice();
  const id = await makeSeat(group, seat);
  await makeGrant(device.id, group, id, grant);
  return { ...device, seat: id };
}

describe('membership', () => {
  it('is an active name of the account, or a live grant', async () => {
    const group = await makeGroup({ name: 'Smokies trip' });
    const account = await makeAccount();
    const device = await makeDevice({ account });
    const seat = await makeSeat(group, { account });
    expect((await ask(device.cookie, group)).status).toBe(200);
    expect(member).toMatchObject({ g: group, seatId: seat, via: 'account' });
    expect(member?.row).toMatchObject({ id: group, name: 'Smokies trip', head_seq: 0 });
    const guest = await guestOf(group);
    expect((await ask(guest.cookie, group)).status).toBe(200);
    expect(member).toMatchObject({ g: group, seatId: guest.seat, via: 'guest' });
    // One read for the session, one for the group.
    expect(log.requests.at(-1)?.q).toBe(2);
  });

  it('goes on in a deleted group, which members can still restore', async () => {
    const guest = await guestOf(await makeGroup({ deletedAt: 1 }));
    expect(await mine(guest.cookie)).toHaveLength(1);
  });

  it('answers every stranger the same, whatever the reason', async () => {
    const group = await makeGroup();
    const purging = await makeGroup({ purgingAt: 1 });
    const account = await makeAccount();
    const removed = await makeDevice({ account });
    await makeSeat(group, { account, status: 'removed' });
    await makeSeat(purging, { account });
    const other = await makeAccount();
    const cases: [string, string, string][] = [
      ['a removed name', removed.cookie, group],
      ['an account in a purging group', removed.cookie, purging],
      ['a claimed name', (await guestOf(group, { account: other })).cookie, group],
      ['a name removed under a grant', (await guestOf(group, { status: 'removed' })).cookie, group],
      ['an old link', (await guestOf(group, {}, { linkEpoch: 0 })).cookie, group],
      ['a revoked grant', (await guestOf(group, {}, { revokedAt: 1 })).cookie, group],
      ['a guest in a purging group', (await guestOf(purging)).cookie, purging],
      ['another group', (await guestOf(await makeGroup())).cookie, group],
      ['no group at all', removed.cookie, '0199f2a0-0000-7000-8000-00000000dead'],
      ['no id at all', removed.cookie, 'x'],
    ];
    const answers = new Set<string>();
    for (const [name, cookie, asked] of cases) {
      const response = await ask(cookie, asked);
      expect(response.status, name).toBe(404);
      answers.add(JSON.stringify([[...response.headers], await response.text()]));
      expect(await mine(cookie), name).not.toContainEqual(expect.stringContaining(asked));
    }
    expect(answers.size).toBe(1);
    expect(member).toBeNull();
  });

  it('is the account name when a device has both, for one group and for all', async () => {
    const account = await makeAccount();
    const device = await makeDevice({ account });
    const [both, only] = [await makeGroup(), await makeGroup()];
    const [free, own, guest] = [
      await makeSeat(both),
      await makeSeat(both, { account }),
      await makeSeat(only),
    ];
    await makeGrant(device.id, both, free);
    await makeGrant(device.id, only, guest);
    await ask(device.cookie, both);
    expect(member).toMatchObject({ seatId: own, via: 'account' });
    expect(await mine(device.cookie)).toEqual(
      [`${both} ${own} account`, `${only} ${guest} guest`].sort(),
    );
  });

  it('is none without a session', async () => {
    const response = await callRoutes(ROUTES, '/api/probe/open');
    expect(await response.json()).toEqual({ groups: [] });
  });

  it('is never read for the account a guest device once had', async () => {
    const account = await makeAccount();
    const group = await makeGroup();
    await makeSeat(group, { account });
    const guest = await makeDevice();
    await env.LEDGER.prepare('UPDATE devices SET account_id = ?2 WHERE id = ?1')
      .bind(guest.id, account)
      .run();
    expect(await mine(guest.cookie)).toEqual([]);
    expect((await ask(guest.cookie, group)).status).toBe(404);
  });
});
