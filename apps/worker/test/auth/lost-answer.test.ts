import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import type { SyncReply } from '@pitchkin/engine';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/auth/keys';
import { overrideDeps, type Deps } from '../../src/deps';
import { ROUTES } from '../../src/routes';
import { Authenticator, storePasskey } from '../helpers/authenticator';
import { QUIET, runAt } from '../helpers/jobs';
import { fakeSender, subscriptionAt } from '../helpers/push';
import { call } from '../helpers/request';
import {
  beforeBatch,
  cookieOf,
  deviceRow,
  emptyLedger,
  eventsOf,
  expectBudget,
  jobsNow,
  post,
  rowsOf,
  withDb,
} from '../helpers/signin';
import {
  fakePasswords,
  makeLink,
  makeToken,
  NOW_S,
  setPasswordTime,
  withTokens,
} from '../helpers/tokens';
import {
  makeAccount,
  makeCode,
  makeDevice,
  makeGrant,
  makeGroup,
  makeInvite,
  makeSeat,
  tagOf,
} from '../helpers/world';

const PW = TEST_EPOCH - 86_400_000;
const TEN_MINUTES = 600_000;
const CODES = ['01AB23CD45EF67GH', '99ZZ88YY77XX66WW'] as const;

type Phone = { id: string; cookie: string };
let account = '';
let group = '';
let phone: Phone = { id: '', cookie: '' };
let passwords = fakePasswords(PW);

/** Replaces some parts beside Google and the time, which is some milliseconds into the tests. */
function given(partial: Partial<Deps> = {}, after = 0): void {
  withTokens({ clock: testClock(TEST_EPOCH + after), passwords, ...partial });
}
beforeEach(async () => {
  passwords = fakePasswords(PW);
  await emptyLedger();
  account = await makeAccount();
  await makeLink(account);
  await setPasswordTime(account, PW);
  for (const code of CODES) await makeCode(account, code);
  // The phone of a guest who has a place in one group.
  group = await makeGroup();
  phone = await makeDevice();
  await makeGrant(phone.id, group, await makeSeat(group));
  given();
});
afterEach(() => overrideDeps(null));

/** Signs in with a password that was typed some milliseconds into the tests. */
const signIn = async (cookie?: string, after = 0, sub?: string): Promise<Response> => {
  const at = NOW_S - 1 + after / 1_000;
  const token = await makeToken({
    iat: at,
    auth_time: at,
    exp: at + 3_600,
    ...(sub === undefined ? {} : { sub }),
  });
  return post('/api/auth/signin', { idToken: token, locale: 'es' }, cookie);
};

/** Signs in with a recovery code. */
const recover = (code: string, cookie: string): Promise<Response> =>
  post('/api/auth/recovery', { code, locale: 'es' }, cookie);

/** Signs in with a passkey, from its beginning. */
async function assert(by: Authenticator, session: string): Promise<Response> {
  const path = '/api/auth/passkey/options';
  const begun = await post(path, { purpose: 'signin' }, session);
  const { options } = (await begun.clone().json()) as { options: { challenge: string } };
  const sealed = (begun.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
  return call('/api/auth/passkey/verify', {
    method: 'POST',
    body: { purpose: 'signin', response: await by.signIn(options), locale: 'es' },
    headers: { cookie: `pk_s=${session}; ${sealed}` },
  });
}

/** The device of a sign-in that worked. */
function deviceOf(response: Response): Phone {
  expect(response.status).toBe(200);
  const cookie = cookieOf(response) as string;
  return { id: cookie.split('.')[0] as string, cookie };
}

/** The first sync of a phone. */
async function sync({ id, cookie }: Phone): Promise<Response> {
  const body = {
    // Without ops it does not matter which account the phone takes to be signed in.
    ...{ tag: await tagOf(id), account: null, cursors: {}, account_seq: null, account_rev: null },
    ...{ client_version: '1.0.0', ops: [], diag: null },
  };
  return call('/api/sync', { method: 'POST', body, cookie });
}

/** The groups in it. */
async function groupsOf(phone: Phone): Promise<string[]> {
  const response = await sync(phone);
  expect(response.status).toBe(200);
  return ((await response.json()) as SyncReply).groups.map(({ g }) => g);
}

/** The hash of a cookie's secret, as a row gives it. */
const hashOf = async (cookie: string): Promise<number[]> =>
  Array.from(await sha256(cookie.split('.')[1] ?? ''));

/** The status, the text without its own number and the cookies of an answer. */
async function whole(response: Response): Promise<unknown[]> {
  const body = (await response.json()) as Record<string, unknown>;
  delete body['instance'];
  delete body['rid'];
  return [response.status, body, response.headers.getSetCookie()];
}

describe('a guest whose sign-in is never answered', () => {
  it('signs in once more, and again, on the same device with its groups', async () => {
    const cookies = [];
    for (const minutes of [0, 9, 18]) {
      given({}, minutes * 60_000);
      const again = deviceOf(await signIn(phone.cookie, minutes * 60_000));
      expect(again.id).toBe(phone.id);
      cookies.push(again.cookie);
      expect(await deviceRow(phone.id)).toMatchObject({
        account_id: account,
        auth_at: TEST_EPOCH + minutes * 60_000,
        secret_hash: await hashOf(again.cookie),
        old_secret_hash: await hashOf(phone.cookie),
      });
    }
    expect(await rowsOf('devices')).toHaveLength(1);
    const [first = '', second = '', last = ''] = cookies;
    expect(await groupsOf({ id: phone.id, cookie: last })).toEqual([group]);
    // The secrets in between are dead too, and only the one of the guest is good for a sign-in.
    for (const cookie of [first, second]) {
      expect((await post('/api/auth/signout', undefined, cookie)).status).toBe(401);
      expect(deviceOf(await signIn(cookie, 18 * 60_000)).id).not.toBe(phone.id);
    }
  });

  it('signs in with a passkey after a password, and with a code after a code', async () => {
    const passkey = await Authenticator.create();
    await storePasskey(account, passkey);
    await signIn(phone.cookie);
    await assert(passkey, phone.cookie);
    await assert(passkey, phone.cookie);
    await recover(CODES[0], phone.cookie);
    const again = deviceOf(await recover(CODES[1], phone.cookie));
    expect(again.id).toBe(phone.id);
    expect(await rowsOf('devices')).toHaveLength(1);
    expect(await groupsOf(again)).toEqual([group]);
  });

  it('signs in on the same device when it was a sign-up that nobody answered', async () => {
    const invite = await makeInvite(account);
    const sub = 'login-bo';
    const idToken = await makeToken({ sub, email: 'bo@example.com' });
    const signUp = { invite, idToken, displayName: 'Bo', locale: 'es' };
    expect((await post('/api/auth/signup', signUp, phone.cookie)).status).toBe(200);
    expect((await post('/api/auth/signup', signUp, phone.cookie)).status).toBe(409);
    const again = deviceOf(await signIn(phone.cookie, 0, sub));
    expect(again.id).toBe(phone.id);
    expect(await groupsOf(again)).toEqual([group]);
  });

  it('keeps the device also when that sign-in noticed a reset', async () => {
    passwords = fakePasswords(PW + 5_000);
    given();
    await signIn(phone.cookie);
    const again = deviceOf(await signIn(phone.cookie));
    expect(again.id).toBe(phone.id);
    expect(await groupsOf(again)).toEqual([group]);
  });

  it('tells the other devices of each sign-in, since anybody could have sent it', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    await signIn(phone.cookie);
    await signIn(phone.cookie);
    expect((await jobsNow()).map(({ id }) => id)).toEqual([
      `alert:${account}:1`,
      `alert:${account}:2`,
    ]);
    expect((await eventsOf(account)).map(([kind, device]) => [kind, device])).toEqual([
      ['device.signin', phone.id],
      ['device.signin', phone.id],
    ]);
  });

  it('gets one device when two more tries come at once', async () => {
    await signIn(phone.cookie);
    const handed: Phone[] = [];
    const opens = async (): Promise<number[]> =>
      Promise.all(handed.map(async (each) => (await sync(each)).status));
    const second = async (): Promise<unknown> => {
      given();
      handed.push(deviceOf(await signIn(phone.cookie)));
      return expect(await opens()).toEqual([200]);
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, second)));
    handed.push(deviceOf(await signIn(phone.cookie)));
    // Each cookie was good when it was given, and the one given last is the one that stays.
    expect(await opens()).toEqual([401, 200]);
    expect(handed.map(({ id }) => id)).toEqual([phone.id, phone.id]);
    expect(await rowsOf('devices')).toHaveLength(1);
  });

  it('never gets a cookie that opens nothing when its device changed in between', async () => {
    await signIn(phone.cookie);
    const changes = (): Promise<unknown> =>
      env.LEDGER.prepare("UPDATE devices SET secret_hash = x'01' WHERE id = ?1")
        .bind(phone.id)
        .run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, changes)));
    const again = deviceOf(await signIn(phone.cookie));
    expect(again.id).toBe(phone.id);
    expect(await groupsOf(again)).toEqual([group]);
  });

  it('costs what the budget says', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    await signIn(phone.cookie);
    // Once more than the others: only here is the replaced secret looked for.
    await expectBudget('POST /api/auth/signin#unanswered', given, () => signIn(phone.cookie), 6);
  });
});

describe('a device of an account whose fresh sign-in is never answered', () => {
  it('signs in again as the same device', async () => {
    const mine = await makeDevice({ account });
    expect(
      (await post('/api/auth/fresh', { idToken: await makeToken() }, mine.cookie)).status,
    ).toBe(200);
    expect(deviceOf(await signIn(mine.cookie)).id).toBe(mine.id);
  });

  it('remembers the last secret only', async () => {
    const mine = await makeDevice({ account });
    const next = deviceOf(await signIn(mine.cookie));
    deviceOf(await signIn(next.cookie));
    expect((await deviceRow(mine.id))['old_secret_hash']).toEqual(await hashOf(next.cookie));
    expect(deviceOf(await signIn(mine.cookie)).id).not.toBe(mine.id);
  });
});

describe('a phone whose device somebody takes over by the secret that it replaced', () => {
  const APPLE = 'https://web.push.apple.com/victim';

  /** Whom the alerts reach, by the last part of the address. */
  async function reached(): Promise<string[]> {
    const push = fakeSender();
    await runAt(QUIET, undefined, { push });
    return push.sent.map(({ to: { endpoint } }) => endpoint.split('/').at(-1) ?? '').sort();
  }

  it.each([
    ['a password', false],
    ['a new password', true],
  ])('is told of a sign-in with %s, and so is every other device', async (_, reset) => {
    const mine = await makeDevice({ account, endpoint: APPLE });
    await makeDevice({ account, endpoint: 'https://web.push.apple.com/other' });
    const owner = await post('/api/auth/fresh', { idToken: await makeToken() }, mine.cookie);
    expect(owner.status).toBe(200);
    expect(await rowsOf('jobs')).toEqual([]);
    if (reset) passwords = fakePasswords(PW + 5_000);
    given();
    expect(deviceOf(await signIn(mine.cookie)).id).toBe(mine.id);
    expect(await reached()).toEqual(['other', 'victim']);
  });

  it('is told when it is the only device', async () => {
    const mine = await makeDevice({ account, endpoint: APPLE });
    await post('/api/auth/fresh', { idToken: await makeToken() }, mine.cookie);
    await signIn(mine.cookie);
    expect(await reached()).toEqual(['victim']);
  });

  it.each([
    ['another address', 'PUT', { ...subscriptionAt('https://web.push.apple.com/thief') }],
    ['no address', 'DELETE', undefined],
  ])('is told although the device has %s since', async (_, method, sub) => {
    const mine = await makeDevice({ account, endpoint: APPLE });
    await post('/api/auth/fresh', { idToken: await makeToken() }, mine.cookie);
    const thief = deviceOf(await signIn(mine.cookie));
    const body =
      sub === undefined
        ? undefined
        : { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } };
    const changed = await call('/api/push/subscription', { method, body, cookie: thief.cookie });
    expect(changed.status).toBeLessThan(300);
    expect(await reached()).toEqual(['victim']);
  });

  it('is told again by the run that comes after a failure', async () => {
    const mine = await makeDevice({ account, endpoint: APPLE });
    await post('/api/auth/fresh', { idToken: await makeToken() }, mine.cookie);
    await signIn(mine.cookie);
    await runAt(QUIET, undefined, { push: fakeSender(() => 503) });
    const push = fakeSender();
    await runAt(QUIET + 60_000, undefined, { push });
    expect(push.sent.map(({ to }) => to.endpoint)).toEqual([APPLE]);
  });
});

describe('a secret that a sign-in replaced', () => {
  beforeEach(async () => {
    await signIn(phone.cookie);
  });

  /** Signs in with the old cookie, which must make another device without any group. */
  async function expectWorthNothing(after = 0, sub?: string): Promise<void> {
    const before = await deviceRow(phone.id);
    const other = deviceOf(await signIn(phone.cookie, after, sub));
    expect(other.id).not.toBe(phone.id);
    expect(await deviceRow(phone.id)).toEqual(before);
    expect(await groupsOf(other)).toEqual([]);
  }

  it('is good for 10 minutes to the millisecond', async () => {
    given({}, TEN_MINUTES + 1);
    await expectWorthNothing(TEN_MINUTES);
    given({}, TEN_MINUTES);
    expect(deviceOf(await signIn(phone.cookie, TEN_MINUTES)).id).toBe(phone.id);
  });

  it('is not made young again by a session that is used', async () => {
    await env.LEDGER.prepare('UPDATE devices SET last_seen_at = ?2, expires_at = ?2 WHERE id = ?1')
      .bind(phone.id, TEST_EPOCH + 900_000_000)
      .run();
    given({}, TEN_MINUTES + 1);
    await expectWorthNothing(TEN_MINUTES);
  });

  it('gives whoever found it nothing with an account of their own', async () => {
    await makeLink(await makeAccount({ name: 'Eve' }), 'login-eve');
    await expectWorthNothing(0, 'login-eve');
  });

  it('is worth nothing on a device that was signed out', async () => {
    await env.LEDGER.prepare('UPDATE devices SET revoked_at = ?2 WHERE id = ?1')
      .bind(phone.id, TEST_EPOCH)
      .run();
    await expectWorthNothing();
  });

  it('is worth nothing on a device of an older epoch', async () => {
    await env.LEDGER.prepare('UPDATE accounts SET session_epoch = 2').run();
    await expectWorthNothing();
  });

  it('is forgotten when the device signs out', async () => {
    const now = deviceOf(await signIn(phone.cookie));
    expect((await post('/api/auth/signout', undefined, now.cookie)).status).toBe(200);
    expect((await deviceRow(phone.id))['old_secret_hash']).toBeNull();
    await expectWorthNothing();
  });

  it('is forgotten when another device ends the sessions of the account', async () => {
    const [mine, stranger] = [await makeDevice({ account }), await makeDevice()];
    await makeLink(await makeAccount(), 'login-bo');
    await signIn(stranger.cookie, 0, 'login-bo');
    passwords = fakePasswords(PW + 5_000);
    given();
    await signIn(mine.cookie);
    expect((await deviceRow(phone.id))['old_secret_hash']).toBeNull();
    // Its own stays, and so does that of another account.
    for (const { id, cookie } of [mine, stranger])
      expect((await deviceRow(id))['old_secret_hash']).toEqual(await hashOf(cookie));
    await expectWorthNothing();
  });

  it('opens no route, and answers as any wrong secret does', async () => {
    const wrong = phone.cookie.slice(0, -1) + (phone.cookie.endsWith('A') ? 'B' : 'A');
    const asks: [string, string, unknown][] = [
      ...ROUTES.filter(({ auth }) => auth !== 'none').map(
        ({ method, path, body }): [string, string, unknown] => [
          method,
          path.replace(':group', group),
          body === null ? undefined : {},
        ],
      ),
      ['POST', '/api/auth/passkey/options', { purpose: 'fresh' }],
      ['POST', '/api/auth/passkey/options', { purpose: 'add' }],
    ];
    expect(asks.length).toBeGreaterThanOrEqual(8);
    const before = await deviceRow(phone.id);
    for (const [method, path, body] of asks) {
      const [old, other] = [phone.cookie, wrong].map((cookie) =>
        call(path, { method, body, cookie }),
      );
      const answer = await whole((await old) as Response);
      expect(answer, path).toMatchObject([401, { code: 'signed_out' }, []]);
      expect(answer, path).toEqual(await whole((await other) as Response));
    }
    expect(await deviceRow(phone.id)).toEqual(before);
  });
});
