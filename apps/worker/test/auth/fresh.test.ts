import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps, type Deps } from '../../src/deps';
import { problemOf } from '../helpers/request';
import {
  beforeBatch,
  beforeRead,
  cookieOf,
  deviceRow,
  emptyLedger,
  eventsOf,
  expectBudget,
  jobsNow,
  post,
  rowsOf,
  withDb,
  withoutCounters,
} from '../helpers/signin';
import {
  fakePasswords,
  makeLink,
  makeToken,
  NOW_S,
  setPasswordTime,
  withTokens,
} from '../helpers/tokens';
import { makeAccount, makeDevice, tagOf } from '../helpers/world';

const PW = TEST_EPOCH - 86_400_000;
const FRESH = '/api/auth/fresh';
const CHANGED = '/api/auth/password-changed';
const HOUR = 3_600_000;
/** The label of a request without a user agent. */
const LABEL = 'Browser';

let account = '';
let passwords = fakePasswords(PW);

/** Replaces some parts beside the fixed time and Google. */
function given(partial: Partial<Deps> = {}): void {
  withTokens({ clock: testClock(TEST_EPOCH), passwords, ...partial });
}
beforeEach(async () => {
  await emptyLedger();
  passwords = fakePasswords(PW);
  account = await makeAccount();
  await makeLink(account);
  await setPasswordTime(account, PW);
  given();
});
afterEach(() => overrideDeps(null));

/** Proves the password again. */
const prove = async (cookie?: string, path = FRESH, changes = {}): Promise<Response> =>
  post(path, { idToken: await makeToken(changes) }, cookie);

/** Whether a cookie still opens a route of a device. */
const lives = async (cookie: string | undefined): Promise<unknown[]> =>
  problemOf(await post('/api/auth/signout', undefined, cookie));

/** Runs a statement right before the sign-in is stored. */
const meanwhile = (sql: string, ...values: (string | number)[]): Partial<Deps> =>
  withDb(
    beforeBatch(HOT_STATEMENTS.guardEventSeq, () =>
      env.LEDGER.prepare(sql)
        .bind(...values)
        .run(),
    ),
  );

describe('a fresh sign-in', () => {
  it('sets when the person last proved who they are and replaces the secret', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH - HOUR });
    await env.LEDGER.prepare("UPDATE devices SET locale = 'es'").run();
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const response = await prove(device.cookie);
    expect(await response.clone().json()).toEqual({
      account: { id: account, name: 'Ana' },
      fresh: true,
      me: { account, tag: await tagOf(device.id) },
    });
    const cookie = cookieOf(response) as string;
    expect(cookie.split('.')[0]).toBe(device.id);
    expect(await deviceRow(device.id)).toMatchObject({
      auth_at: TEST_EPOCH,
      last_seen_at: TEST_EPOCH,
      session_epoch: 1,
      locale: 'es',
    });
    expect(await eventsOf(account)).toEqual([
      ['device.signin', device.id, { m: 'password', f: 1, l: LABEL }],
    ]);
    // It is the same device, so nobody is alarmed.
    expect(await jobsNow()).toEqual([]);
    expect((await rowsOf('accounts'))[0]).toMatchObject({ session_epoch: 1, pw_updated_at: PW });
    expect(await lives(device.cookie)).toEqual([401, 'signed_out']);
    expect(await lives(cookie)).toEqual([200, null]);
  });

  it('takes no login of another account, and none without an account', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    await makeLink(await makeAccount(), 'login-bo');
    const before = await withoutCounters();
    for (const path of [FRESH, CHANGED])
      for (const sub of ['login-bo', 'login-none']) {
        const response = await prove(device.cookie, path, { sub });
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(await problemOf(response)).toEqual([403, 'forbidden']);
      }
    expect(await withoutCounters()).toEqual(before);
    expect(passwords.asked).toEqual([]);
  });

  it('needs a session of an account and a token of the last 5 minutes', async () => {
    const guest = await makeDevice();
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    expect(await problemOf(await prove())).toEqual([401, 'signed_out']);
    expect(await problemOf(await prove(guest.cookie))).toEqual([403, 'forbidden']);
    for (const path of [FRESH, CHANGED]) {
      const old = await prove(device.cookie, path, { auth_time: NOW_S - 301 });
      expect(old.headers.getSetCookie()).toEqual([]);
      expect(await problemOf(old)).toEqual([401, 'token_invalid']);
    }
    expect((await deviceRow(device.id))['auth_at']).toBe(TEST_EPOCH);
  });

  it('is counted for each device: the 31st of a day is refused', async () => {
    let { cookie } = await makeDevice({ account });
    for (let i = 0; i < 30; i += 1) cookie = cookieOf(await prove(cookie)) as string;
    expect(await problemOf(await prove(cookie))).toEqual([429, 'rate_limited']);
    // A password change takes from the same count.
    expect(await problemOf(await prove(cookie, CHANGED))).toEqual([429, 'rate_limited']);
  });

  it('never belongs to the owner, who has passkeys only', async () => {
    const owner = await makeAccount({ role: 'owner' });
    await makeLink(owner, 'login-owner');
    const device = await makeDevice({ account: owner });
    const response = await prove(device.cookie, FRESH, { sub: 'login-owner' });
    expect(await problemOf(response)).toEqual([401, 'token_invalid']);
  });

  it('does not bring back a device that was signed out in between', async () => {
    const device = await makeDevice({ account });
    given(meanwhile('UPDATE devices SET revoked_at = ?2 WHERE id = ?1', device.id, TEST_EPOCH));
    const response = await prove(device.cookie);
    expect(await problemOf(response)).toEqual([401, 'device_revoked']);
    expect(await deviceRow(device.id)).toMatchObject({ revoked_at: TEST_EPOCH, auth_at: null });
    expect(await eventsOf(account)).toEqual([]);
  });

  it('does not outlive a password change made in between', async () => {
    const device = await makeDevice({ account });
    given(
      meanwhile(
        'UPDATE accounts SET session_epoch = session_epoch + 1, event_seq = event_seq + 1 WHERE id = ?1',
        account,
      ),
    );
    const response = await prove(device.cookie);
    expect(response.headers.getSetCookie()).toEqual([
      'pk_s=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict',
    ]);
    expect(await problemOf(response)).toEqual([401, 'signed_out']);
    expect((await deviceRow(device.id))['session_epoch']).toBe(1);
  });
});

describe('a password that was reset, at a fresh sign-in', () => {
  it('signs out every other device and tells them, as at a sign-in', async () => {
    passwords = fakePasswords(PW + 1_001);
    given();
    const device = await makeDevice({ account, authAt: TEST_EPOCH - HOUR });
    const other = await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const cookie = cookieOf(await prove(device.cookie));
    expect((await rowsOf('accounts'))[0]).toMatchObject({
      session_epoch: 2,
      pw_updated_at: PW + 1_001,
    });
    expect(await eventsOf(account)).toEqual([
      ['password.changed', device.id, { how: 'reset' }],
      ['device.signin', device.id, { m: 'password', f: 1, l: LABEL }],
    ]);
    expect(await jobsNow()).toEqual([
      {
        id: `alert:${account}:1`,
        payload: {
          e: 'password.changed',
          l: LABEL,
          subs: [{ endpoint: 'https://push.example.com/1', keys: { p256dh: 'key', auth: 'auth' } }],
        },
      },
    ]);
    expect((await deviceRow(other.id))['push_endpoint']).toBeNull();
    expect(await lives(other.cookie)).toEqual([401, 'signed_out']);
    expect(await lives(cookie)).toEqual([200, null]);
  });

  it('cannot pass for a change in the app afterwards', async () => {
    passwords = fakePasswords(PW + 86_400_000);
    given();
    const device = await makeDevice({ account });
    const cookie = cookieOf(await prove(device.cookie));
    expect((await prove(cookie, CHANGED)).status).toBe(200);
    expect((await eventsOf(account)).filter(([kind]) => kind === 'password.changed')).toEqual([
      ['password.changed', device.id, { how: 'reset' }],
    ]);
    expect((await rowsOf('accounts'))[0]).toMatchObject({ session_epoch: 2 });
  });

  it('is not one within a second, nor when the ledger knew no time, which it learns', async () => {
    passwords = fakePasswords(PW + 1_000);
    given();
    const { cookie } = await makeDevice({ account });
    const next = cookieOf(await prove(cookie));
    expect((await rowsOf('accounts'))[0]).toMatchObject({ session_epoch: 1, pw_updated_at: PW });
    await setPasswordTime(account, null);
    expect((await prove(next)).status).toBe(200);
    expect((await rowsOf('accounts'))[0]).toMatchObject({
      session_epoch: 1,
      pw_updated_at: PW + 1_000,
    });
  });

  it('is asked for again when the account changed in between, and counted once', async () => {
    const device = await makeDevice({ account });
    given(meanwhile('UPDATE accounts SET event_seq = event_seq + 1 WHERE id = ?1', account));
    expect((await prove(device.cookie)).status).toBe(200);
    expect(passwords.asked).toHaveLength(2);
    expect(await rowsOf('counters')).toMatchObject([{ bucket: `fresh:${device.id}`, n: 1 }]);
  });

  it('is asked for, and without an answer nothing is written', async () => {
    const device = await makeDevice({ account });
    const before = await withoutCounters();
    given({ passwords: fakePasswords('refused') });
    expect(await problemOf(await prove(device.cookie))).toEqual([401, 'token_invalid']);
    given({ passwords: fakePasswords('unavailable') });
    const later = await prove(device.cookie);
    expect(later.headers.get('retry-after')).toBe('5');
    expect(later.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(later)).toEqual([503, 'upstream_unavailable']);
    expect(await withoutCounters()).toEqual(before);
  });
});

describe('a session that ends while its request is read', () => {
  it('is not brought back: the account is of a newer epoch than the device', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const bump = (): Promise<unknown> =>
      env.LEDGER.prepare(
        'UPDATE accounts SET session_epoch = session_epoch + 1, event_seq = event_seq + 1',
      ).run();
    for (const path of [FRESH, CHANGED]) {
      given(withDb(beforeRead(HOT_STATEMENTS.authLink, bump)));
      const response = await prove(device.cookie, path);
      expect(await problemOf(response)).toEqual([401, 'signed_out']);
      await env.LEDGER.prepare('UPDATE accounts SET session_epoch = 1').run();
    }
    expect(await eventsOf(account)).toEqual([]);
    expect(await deviceRow(device.id)).toMatchObject({ session_epoch: 1 });
  });
});

describe('a changed password', () => {
  beforeEach(() => {
    passwords = fakePasswords(PW + 60_000);
    given();
  });

  it('signs out every other device, tells them, and keeps this one', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const other = await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const cookie = cookieOf(await prove(device.cookie, CHANGED));
    expect((await rowsOf('accounts'))[0]).toMatchObject({
      session_epoch: 2,
      pw_updated_at: PW + 60_000,
    });
    expect(await eventsOf(account)).toEqual([
      ['password.changed', device.id, { how: 'app' }],
      ['device.signin', device.id, { m: 'password', f: 1, l: LABEL }],
    ]);
    expect(await jobsNow()).toEqual([
      {
        id: `alert:${account}:1`,
        payload: {
          e: 'password.changed',
          l: LABEL,
          subs: [{ endpoint: 'https://push.example.com/1', keys: { p256dh: 'key', auth: 'auth' } }],
        },
      },
    ]);
    expect((await deviceRow(other.id))['push_endpoint']).toBeNull();
    expect(await lives(other.cookie)).toEqual([401, 'signed_out']);
    expect(await lives(cookie)).toEqual([200, null]);
  });

  it.each([
    ['the one that is known', 0],
    ['older', -5_000],
  ])('whose time is %s was not changed: a fresh sign-in, and no more', async (_, later) => {
    passwords = fakePasswords(PW + later);
    given();
    const device = await makeDevice({ account, authAt: TEST_EPOCH - HOUR / 60 });
    const other = await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const cookie = cookieOf(await prove(device.cookie, CHANGED));
    expect((await rowsOf('accounts'))[0]).toMatchObject({ session_epoch: 1, pw_updated_at: PW });
    expect(await eventsOf(account)).toEqual([
      ['device.signin', device.id, { m: 'password', f: 1, l: LABEL }],
    ]);
    expect(await jobsNow()).toEqual([]);
    expect((await deviceRow(device.id))['auth_at']).toBe(TEST_EPOCH);
    expect(await lives(other.cookie)).toEqual([200, null]);
    expect(await lives(cookie)).toEqual([200, null]);
  });

  it('is one when the ledger knew no time', async () => {
    await setPasswordTime(account, null);
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    expect((await prove(device.cookie, CHANGED)).status).toBe(200);
    expect((await rowsOf('accounts'))[0]).toMatchObject({
      session_epoch: 2,
      pw_updated_at: PW + 60_000,
    });
  });

  it('needs a sign-in of the last 10 minutes', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH - 600_001 });
    expect(await problemOf(await prove(device.cookie, CHANGED))).toEqual([
      403,
      'fresh_signin_required',
    ]);
  });

  it('still needs it when the account changed in between and all is checked once more', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const change = (): Promise<unknown> =>
      env.LEDGER.batch([
        env.LEDGER.prepare('UPDATE accounts SET event_seq = event_seq + 1'),
        env.LEDGER.prepare('UPDATE devices SET auth_at = ?1').bind(TEST_EPOCH - 600_001),
      ]);
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, change)));
    expect(await problemOf(await prove(device.cookie, CHANGED))).toEqual([
      403,
      'fresh_signin_required',
    ]);
    expect((await rowsOf('accounts'))[0]).toMatchObject({ session_epoch: 1, pw_updated_at: PW });
    expect(await eventsOf(account)).toEqual([]);
  });

  it('writes nothing when Google refuses the token or does not answer', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const before = await withoutCounters();
    given({ passwords: fakePasswords('refused') });
    expect(await problemOf(await prove(device.cookie, CHANGED))).toEqual([401, 'token_invalid']);
    given({ passwords: fakePasswords('unavailable') });
    const later = await prove(device.cookie, CHANGED);
    expect(later.headers.get('retry-after')).toBe('5');
    expect(await problemOf(later)).toEqual([503, 'upstream_unavailable']);
    expect(await withoutCounters()).toEqual(before);
  });
});

describe('the budget', () => {
  it('of a fresh sign-in and of a changed password holds', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    let { cookie } = device;
    const again = async (path: string): Promise<Response> => {
      const response = await prove(cookie, path);
      cookie = cookieOf(response) ?? cookie;
      return response;
    };
    await again(FRESH);
    await expectBudget('POST /api/auth/fresh#password', given, () => again(FRESH));
    passwords = fakePasswords(PW + 60_000);
    await expectBudget('POST /api/auth/password-changed#changed', given, () => again(CHANGED));
  });
});
