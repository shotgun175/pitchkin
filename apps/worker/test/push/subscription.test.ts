import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps, type Deps } from '../../src/deps';
import { toB64url } from '../../src/ports/b64';
import { checkSubscription, endpointOf } from '../../src/push/subscription';
import { dumpAll } from '../helpers/db';
import { RFC, subscriptionAt } from '../helpers/push';
import { call, problemOf } from '../helpers/request';
import {
  beforeBatch,
  deviceRow,
  emptyLedger,
  expectBudget,
  rowsOf,
  withDb,
} from '../helpers/signin';
import {
  makeAccount,
  makeDevice as makeBareDevice,
  makeGrant,
  makeGroup,
  makeSeat,
} from '../helpers/world';
import { HOT_STATEMENTS } from '@pitchkin/db';

const PATH = '/api/push/subscription';
const APPLE = 'https://web.push.apple.com/QOne';
const KEYS = { p256dh: RFC.p256dh, auth: RFC.auth };

/** An allowed address with a user name or a password before its host. */
const withUser = (username: string, password = ''): string =>
  Object.assign(new URL(APPLE), { username, password }).href;

/** Replaces some parts beside the fixed time. */
const given = (partial: Partial<Deps> = {}, now = TEST_EPOCH): void =>
  overrideDeps({ clock: testClock(now), ...partial });
beforeEach(async () => {
  await emptyLedger();
  given();
});
afterEach(() => overrideDeps(null));

/** A device as the helper makes it, and a guest's one with a place in a group, which an address needs. */
async function makeDevice(
  options: Parameters<typeof makeBareDevice>[0] = {},
): Promise<{ id: string; cookie: string }> {
  const device = await makeBareDevice(options);
  if (options.account !== undefined) return device;
  const g = await makeGroup();
  await makeGrant(device.id, g, await makeSeat(g));
  return device;
}

/** Sends a subscription. */
const put = (cookie: string, endpoint: string, keys: object = KEYS): Promise<Response> =>
  call(PATH, { method: 'PUT', cookie, body: { endpoint, keys } });
/** Takes it back. */
const drop = (cookie: string): Promise<Response> => call(PATH, { method: 'DELETE', cookie });

describe('an address to push to', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
    'https://web.push.apple.com/QOne',
    'https://a.b.push.apple.com/x',
    'https://wns2-by3p.notify.windows.com/w/?token=BQ%3d',
  ])('is one of a known push service: %s', (endpoint) => {
    expect(checkSubscription(subscriptionAt(endpoint))).toBe(true);
    expect(endpointOf(endpoint)).toBe(endpoint);
  });

  it.each([
    'https://evil-push.apple.com.example.com/x',
    'https://evilpush.apple.com/x',
    'https://push.apple.com/x',
    'https://.push.apple.com/x',
    'https://a..push.apple.com/x',
    'https://web.push.apple.com./x',
    'https://fcm.googleapis.com./x',
    'https://x.fcm.googleapis.com/x',
    'https://example.com/fcm.googleapis.com',
    'https://example.com#.push.apple.com',
    'https://example.com\\.push.apple.com/x',
    'http://web.push.apple.com/x',
    'https://web.push.apple.com:8443/x',
    withUser('somebody'),
    withUser('somebody', 'secret'),
    withUser('', 'secret'),
    'https://127.0.0.1/x',
    'web.push.apple.com/x',
    '',
  ])('is nothing else: %s', (endpoint) => {
    expect(checkSubscription(subscriptionAt(endpoint))).toBe(false);
    expect(endpointOf(endpoint)).toBeNull();
  });

  it('is what the parser makes of the text, not the text', () => {
    expect(endpointOf('HTTPS://WEB.Push.Apple.com:443/Q?a=b')).toBe(
      'https://web.push.apple.com/Q?a=b',
    );
    expect(endpointOf(' https://web.push\n.apple.com/Q ')).toBe('https://web.push.apple.com/Q');
  });

  it('has at most 1,024 characters, also once it is parsed', () => {
    const long = `https://web.push.apple.com/${'x'.repeat(997)}`;
    expect(long).toHaveLength(1_024);
    expect(endpointOf(long)).toBe(long);
    expect(endpointOf(`${long}x`)).toBeNull();
    // Each of these takes nine characters once it is written for a request.
    expect(endpointOf(`https://web.push.apple.com/${'\u{20ac}'.repeat(200)}`)).toBeNull();
  });

  it('comes with a key of 65 bytes that starts with 4, and a secret of 16', () => {
    const bytes = (n: number, first = 4): string => {
      const made = new Uint8Array(n);
      made[0] = first;
      return toB64url(made);
    };
    const fits = (keys: object): boolean =>
      checkSubscription({ ...subscriptionAt(APPLE), ...keys });
    expect(fits({ p256dh: bytes(65), auth: bytes(16) })).toBe(true);
    for (const keys of [
      { p256dh: bytes(64) },
      { p256dh: bytes(66) },
      { p256dh: bytes(65, 3) },
      { p256dh: `${RFC.p256dh}=` },
      { p256dh: '' },
      { auth: bytes(15) },
      { auth: bytes(17) },
      { auth: 'not base64url!' },
    ])
      expect(fits(keys), JSON.stringify(keys)).toBe(false);
  });
});

describe('PUT /api/push/subscription', () => {
  it('stores the three parts for the device that asks, and forgets old failures', async () => {
    const [mine, other] = [await makeDevice(), await makeDevice()];
    await env.LEDGER.prepare('UPDATE devices SET push_failures = 4').run();
    const response = await put(mine.cookie, 'https://WEB.push.apple.com:443/QOne');
    expect([response.status, await response.json()]).toEqual([200, { ok: true }]);
    expect(await deviceRow(mine.id)).toMatchObject({
      push_endpoint: APPLE,
      push_p256dh: RFC.p256dh,
      push_auth: RFC.auth,
      push_failures: 0,
    });
    expect(await deviceRow(other.id)).toMatchObject({ push_endpoint: null, push_failures: 4 });
  });

  it('writes nothing for the same subscription again, and stores one with other keys', async () => {
    const { id, cookie } = await makeDevice();
    await put(cookie, APPLE);
    const before = await dumpAll();
    expect((await put(cookie, APPLE)).status).toBe(200);
    expect(await dumpAll()).toEqual(before);
    const auth = toB64url(new Uint8Array(16));
    expect((await put(cookie, APPLE, { ...KEYS, auth })).status).toBe(200);
    expect(await deviceRow(id)).toMatchObject({ push_auth: auth });
    expect(await rowsOf('counters')).toMatchObject([{ bucket: `push_sub:${id}`, n: 2 }]);
  });

  it('takes 20 changes a day', async () => {
    const { id, cookie } = await makeDevice();
    for (let n = 1; n <= 20; n += 1) expect((await put(cookie, `${APPLE}-${n}`)).status).toBe(200);
    expect(await problemOf(await put(cookie, `${APPLE}-21`))).toEqual([429, 'rate_limited']);
    expect(await deviceRow(id)).toMatchObject({ push_endpoint: `${APPLE}-20` });
    // The one that is stored is still right.
    expect((await put(cookie, `${APPLE}-20`)).status).toBe(200);
  });

  it('says whether the address or the keys are wrong, and stores nothing', async () => {
    const { cookie } = await makeDevice();
    const before = await dumpAll();
    const refused = (path: string): unknown[] => [
      400,
      'invalid',
      { issues: [{ path, code: 'invalid' }] },
    ];
    expect(await problemOf(await put(cookie, 'https://example.com/x'))).toEqual(
      refused('endpoint'),
    );
    const short = { ...KEYS, auth: toB64url(new Uint8Array(15)) };
    expect(await problemOf(await put(cookie, APPLE, short))).toEqual(refused('keys'));
    expect((await put(cookie, `${APPLE}${'x'.repeat(1_024)}`)).status).toBe(400);
    expect(await dumpAll()).toEqual(before);
  });

  it('takes the address and the keys and nothing else of what a browser holds', async () => {
    const { cookie } = await makeDevice();
    const body = { endpoint: APPLE, keys: KEYS, expirationTime: null };
    expect((await call(PATH, { method: 'PUT', cookie, body })).status).toBe(400);
  });

  it('needs a session', async () => {
    const response = await call(PATH, { method: 'PUT', body: { endpoint: APPLE, keys: KEYS } });
    expect(await problemOf(response)).toEqual([401, 'signed_out']);
    expect(await problemOf(await call(PATH, { method: 'DELETE' }))).toEqual([401, 'signed_out']);
  });

  it('stores nothing for a device that was signed out in between', async () => {
    const { id, cookie } = await makeDevice();
    const revoke = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE devices SET revoked_at = 5 WHERE id = ?1').bind(id).run();
    given(withDb(beforeBatch(HOT_STATEMENTS.storePush, revoke)));
    expect(await problemOf(await put(cookie, APPLE))).toEqual([401, 'device_revoked']);
    expect(await deviceRow(id)).toMatchObject({ push_endpoint: null });
  });

  it('stores nothing with a secret that a sign-in replaced in between', async () => {
    const { id, cookie } = await makeDevice();
    const replace = (): Promise<unknown> =>
      env.LEDGER.prepare("UPDATE devices SET secret_hash = x'01' WHERE id = ?1").bind(id).run();
    given(withDb(beforeBatch(HOT_STATEMENTS.storePush, replace)));
    expect((await put(cookie, APPLE)).status).toBe(401);
    expect(await deviceRow(id)).toMatchObject({ push_endpoint: null });
  });

  it('stores nothing for an account that was deactivated in between', async () => {
    const { id, cookie } = await makeDevice({ account: await makeAccount() });
    const deactivate = (): Promise<unknown> =>
      env.LEDGER.prepare("UPDATE accounts SET status = 'deactivated'").run();
    given(withDb(beforeBatch(HOT_STATEMENTS.storePush, deactivate)));
    expect((await put(cookie, APPLE)).status).toBeGreaterThanOrEqual(400);
    expect(await deviceRow(id)).toMatchObject({ push_endpoint: null });
  });

  it('takes the same address from the other devices of the account, and of nobody else', async () => {
    const [account, stranger] = [await makeAccount(), await makeAccount()];
    const old = await makeDevice({ account, endpoint: APPLE });
    const other = await makeDevice({ account, endpoint: `${APPLE}-other` });
    const theirs = await makeDevice({ account: stranger, endpoint: APPLE });
    const guest = await makeDevice({ endpoint: APPLE });
    const { id, cookie } = await makeDevice({ account });
    expect((await put(cookie, APPLE)).status).toBe(200);
    const at = async (device: string): Promise<unknown> =>
      (await deviceRow(device))['push_endpoint'];
    expect(await deviceRow(old.id)).toMatchObject({
      push_endpoint: null,
      push_p256dh: null,
      push_auth: null,
    });
    expect([await at(id), await at(theirs.id), await at(guest.id)]).toEqual([APPLE, APPLE, APPLE]);
    expect(await at(other.id)).toBe(`${APPLE}-other`);
    // A guest has no account, so it takes nothing from other guests.
    expect((await put((await makeDevice()).cookie, APPLE)).status).toBe(200);
    expect(await at(guest.id)).toBe(APPLE);
  });

  it('takes the address from no other device when it is not stored', async () => {
    const account = await makeAccount();
    const old = await makeDevice({ account, endpoint: APPLE });
    const { id, cookie } = await makeDevice({ account });
    const revoke = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE devices SET revoked_at = 5 WHERE id = ?1').bind(id).run();
    given(withDb(beforeBatch(HOT_STATEMENTS.storePush, revoke)));
    expect((await put(cookie, APPLE)).status).toBe(401);
    expect(await deviceRow(old.id)).toMatchObject({ push_endpoint: APPLE });
  });

  it('stores nothing for a device whose sessions were ended in between', async () => {
    const account = await makeAccount();
    const { id, cookie } = await makeDevice({ account });
    const bump = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE accounts SET session_epoch = 2').run();
    given(withDb(beforeBatch(HOT_STATEMENTS.storePush, bump)));
    expect(await problemOf(await put(cookie, APPLE))).toEqual([401, 'signed_out']);
    expect(await deviceRow(id)).toMatchObject({ push_endpoint: null });
  });

  it.each([
    ['was never in a group', async () => undefined],
    [
      'was signed out of its group',
      async (id: string) => {
        const g = await makeGroup();
        await makeGrant(id, g, await makeSeat(g), { revokedAt: 5 });
      },
    ],
    [
      'came in by a link that was reset',
      async (id: string) => {
        const g = await makeGroup({ linkEpoch: 2 });
        await makeGrant(id, g, await makeSeat(g));
      },
    ],
    [
      'has a name that an account claimed',
      async (id: string) => {
        const g = await makeGroup();
        await makeGrant(id, g, await makeSeat(g, { account: await makeAccount() }));
      },
    ],
    [
      'has a name that was removed',
      async (id: string) => {
        const g = await makeGroup();
        await makeGrant(id, g, await makeSeat(g, { status: 'removed' }));
      },
    ],
    [
      'is in a group that is being erased',
      async (id: string) => {
        const g = await makeGroup({ purgingAt: 5, deletedAt: 1 });
        await makeGrant(id, g, await makeSeat(g));
      },
    ],
  ])('stores nothing for a guest that %s, as for a phone that is nobody', async (_name, place) => {
    const { id, cookie } = await makeBareDevice();
    await place(id);
    const response = await put(cookie, APPLE);
    // The session stays: the phone may join again, and it deletes its copies when it hears a 401.
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await problemOf(response)).toEqual([403, 'forbidden']);
    expect(await deviceRow(id)).toMatchObject({ push_endpoint: null });
    // One place that lives is enough.
    const g = await makeGroup();
    await makeGrant(id, g, await makeSeat(g));
    expect((await put(cookie, APPLE)).status).toBe(200);
    expect(await deviceRow(id)).toMatchObject({ push_endpoint: APPLE });
  });

  it('stays in its budget', async () => {
    const { cookie } = await makeDevice();
    await expectBudget('PUT /api/push/subscription#new', overrideDeps, () => put(cookie, APPLE));
    await expectBudget('DELETE /api/push/subscription#known', overrideDeps, () => drop(cookie));
  });
});

describe('DELETE /api/push/subscription', () => {
  it('drops the three parts of this device, and has nothing to do the second time', async () => {
    const [mine, other] = [await makeDevice(), await makeDevice()];
    await put(mine.cookie, APPLE);
    await put(other.cookie, APPLE);
    expect(await (await drop(mine.cookie)).json()).toEqual({ ok: true });
    expect(await deviceRow(mine.id)).toMatchObject({
      push_endpoint: null,
      push_p256dh: null,
      push_auth: null,
    });
    expect(await deviceRow(other.id)).toMatchObject({ push_endpoint: APPLE });
    const before = await dumpAll();
    given(withDb(beforeBatch('never', () => Promise.resolve())));
    expect((await drop(mine.cookie)).status).toBe(200);
    expect(await dumpAll()).toEqual(before);
  });
});
