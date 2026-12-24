import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overrideDeps, type Deps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { identityToolkit, type PasswordProvider } from '../../src/ports/password-provider';
import { memoryLogger } from '../helpers/fakes';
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
  setCounter,
  withDb,
  withoutCounters,
} from '../helpers/signin';
import {
  emulatorToken,
  fakePasswords,
  JWKS,
  makeLink,
  makeToken,
  setPasswordTime,
  SUBJECT,
  withTokens,
} from '../helpers/tokens';
import { makeAccount, makeDevice, makeGrant, makeGroup, makeSeat, tagOf } from '../helpers/world';

const PW = TEST_EPOCH - 86_400_000;
const NINETY_DAYS = 90 * 86_400_000;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15';
const HERE = 'Safari on iPhone';

let log = memoryLogger();
let passwords = fakePasswords(PW);
let account = '';

/** Replaces some parts beside the fixed time, the log and Google. */
function given(partial: Partial<Deps> = {}): void {
  withTokens({ log, clock: testClock(TEST_EPOCH), passwords, ...partial });
}
beforeEach(async () => {
  log = memoryLogger();
  passwords = fakePasswords(PW);
  await emptyLedger();
  account = await makeAccount();
  await makeLink(account);
  await setPasswordTime(account, PW);
  given();
});
afterEach(() => overrideDeps(null));

/** Signs in with a good token. */
const signIn = async (cookie?: string, token?: string): Promise<Response> =>
  post('/api/auth/signin', { idToken: token ?? (await makeToken()), locale: 'es' }, cookie, {
    'user-agent': IPHONE,
  });

/** Whether a cookie still opens a route of a device. */
const lives = async (cookie: string | undefined): Promise<unknown[]> =>
  problemOf(await post('/api/auth/signout', undefined, cookie));

describe('signing in with a password', () => {
  it('on a phone without a session makes a new device, fresh and in its first 90 days', async () => {
    const response = await signIn();
    expect(response.status).toBe(200);
    const cookie = cookieOf(response) as string;
    const [id = ''] = cookie.split('.');
    expect(await response.json()).toEqual({
      account: { id: account, name: 'Ana' },
      fresh: true,
      me: { account, tag: await tagOf(id) },
    });
    const { secret_hash, ...row } = await deviceRow(id);
    expect(row).toEqual({
      id,
      kind: 'account',
      account_id: account,
      session_epoch: 1,
      auth_at: TEST_EPOCH,
      challenge_hash: null,
      label: HERE,
      locale: 'es',
      created_at: TEST_EPOCH,
      last_seen_at: TEST_EPOCH,
      expires_at: TEST_EPOCH + NINETY_DAYS,
      revoked_at: null,
      push_endpoint: null,
      push_p256dh: null,
      push_auth: null,
      push_failures: 0,
      push_failed_at: null,
      ops_day: null,
      ops_n: 0,
      ops_bytes: 0,
      rows_day: null,
      rows_n: 0,
      old_secret_hash: null,
    });
    expect(secret_hash).toHaveLength(32);
    expect(await eventsOf(account)).toEqual([
      ['device.signin', id, { m: 'password', f: 1, l: HERE }],
    ]);
    expect((await rowsOf('auth_links'))[0]?.['last_used_at']).toBe(TEST_EPOCH);
    expect(await jobsNow()).toEqual([]);
    expect(await lives(cookie)).toEqual([200, null]);
  });

  it('turns the device of a guest into one of the account and keeps its places', async () => {
    const [group, endpoint] = [await makeGroup(), 'https://push.example.com/1'];
    const seat = await makeSeat(group);
    const guest = await makeDevice({ endpoint, lastSeenAt: TEST_EPOCH - 5_000, opsN: 3 });
    await makeGrant(guest.id, group, seat);
    const before = await deviceRow(guest.id);
    const response = await signIn(guest.cookie);
    const cookie = cookieOf(response) as string;
    expect(cookie.split('.')[0]).toBe(guest.id);
    expect(cookie).not.toBe(guest.cookie);
    const { secret_hash, ...after } = await deviceRow(guest.id);
    expect(secret_hash).not.toEqual(before['secret_hash']);
    expect({ ...after, secret_hash: before['secret_hash'] }).toEqual({
      ...before,
      kind: 'account',
      account_id: account,
      session_epoch: 1,
      auth_at: TEST_EPOCH,
      locale: 'es',
      last_seen_at: TEST_EPOCH,
      expires_at: TEST_EPOCH + NINETY_DAYS,
      // It is the newest device of the account, however long it was a guest: alerts go to the oldest.
      created_at: TEST_EPOCH,
      // Whoever used this browser before may have put a subscription of their own there.
      push_endpoint: null,
      push_p256dh: null,
      push_auth: null,
      // For a phone that never hears of this sign-in.
      old_secret_hash: before['secret_hash'],
    });
    expect(await rowsOf('guest_grants')).toMatchObject([
      { device_id: guest.id, seat_id: seat, revoked_at: null },
    ]);
    expect(await rowsOf('seats')).toMatchObject([{ id: seat, account_id: null }]);
    expect(await lives(guest.cookie)).toEqual([401, 'signed_out']);
    expect(await lives(cookie)).toEqual([200, null]);
  });

  it('drops the subscription of a device whose account changes, and of no other', async () => {
    const endpoint = 'https://push.example.com/1';
    const next = await makeAccount();
    for (const [to, kept] of [
      [account, endpoint],
      [next, null],
    ] as const) {
      const device = await makeDevice({ account, endpoint });
      const { secret_hash } = await deviceRow(device.id);
      const old = new Uint8Array(secret_hash as number[]);
      const row = { id: device.id, account: to, epoch: 1, now: TEST_EPOCH, expires: TEST_EPOCH };
      await env.LEDGER.prepare(HOT_STATEMENTS.adoptDevice)
        .bind(JSON.stringify(row), new Uint8Array(32), old, old)
        .run();
      expect(await deviceRow(device.id)).toMatchObject({
        account_id: to,
        push_endpoint: kept,
        push_p256dh: kept && 'key',
        push_auth: kept && 'auth',
      });
    }
  });

  it('on a device of the same account keeps the device and replaces its secret', async () => {
    const [authAt, lastSeenAt] = [TEST_EPOCH - 9_000_000, TEST_EPOCH - 5_000];
    const known = await makeDevice({ account, authAt, lastSeenAt });
    const other = await makeDevice({ account });
    const cookie = cookieOf(await signIn(known.cookie)) as string;
    expect(cookie.split('.')[0]).toBe(known.id);
    expect(await deviceRow(known.id)).toMatchObject({ auth_at: TEST_EPOCH, account_id: account });
    // It keeps its place among the devices of the account, the oldest of which the alerts go to.
    expect(await deviceRow(known.id)).toMatchObject({ created_at: lastSeenAt });
    expect((await rowsOf('devices')).length).toBe(2);
    expect(await eventsOf(account)).toHaveLength(1);
    // It is no new device, so nobody is alarmed.
    expect(await jobsNow()).toEqual([]);
    expect(await lives(known.cookie)).toEqual([401, 'signed_out']);
    expect(await lives(other.cookie)).toEqual([200, null]);
  });

  it('on a device of another account is refused, and writes nothing', async () => {
    const other = await makeDevice({ account: await makeAccount() });
    const before = await withoutCounters();
    const response = await signIn(other.cookie);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(response)).toEqual([409, 'already_signed_in']);
    expect(await withoutCounters()).toEqual(before);
    expect(passwords.asked).toEqual([]);
  });

  it('with a dead session makes a new device and leaves the old one as it is', async () => {
    const revoked = await makeDevice({ account, revokedAt: TEST_EPOCH - 1 });
    const expired = await makeDevice({ account, expiresAt: TEST_EPOCH });
    const ended = await makeDevice({ account, epoch: 0 });
    for (const old of [revoked, expired, ended]) {
      const before = await deviceRow(old.id);
      const cookie = cookieOf(await signIn(old.cookie));
      expect(cookie?.split('.')[0]).not.toBe(old.id);
      expect(await deviceRow(old.id)).toEqual(before);
    }
  });

  it('tells the other devices of a new one', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    await signIn();
    expect(await jobsNow()).toEqual([
      { id: `alert:${account}:1`, payload: { e: 'device.signin', l: HERE } },
    ]);
    expect((await rowsOf('jobs'))[0]).toMatchObject({
      kind: 'alert',
      due_at: TEST_EPOCH,
      group_id: null,
      ref_id: account,
      attempts: 0,
      locked_until: null,
      created_at: TEST_EPOCH,
    });
  });

  it('tells them of a phone that was a guest until now: anybody can begin as one', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    expect((await signIn((await makeDevice()).cookie)).status).toBe(200);
    expect(await jobsNow()).toEqual([
      { id: `alert:${account}:1`, payload: { e: 'device.signin', l: HERE } },
    ]);
  });

  it('tells nobody when every other device is signed out', async () => {
    await makeDevice({ account, revokedAt: TEST_EPOCH - 1 });
    await makeDevice({ account, expiresAt: TEST_EPOCH });
    await makeDevice({ account, epoch: 0 });
    await makeDevice({ account: await makeAccount() });
    await signIn();
    expect(await jobsNow()).toEqual([]);
  });

  it('needs an account that is linked, active and not the owner', async () => {
    const token = (sub: string): Promise<string> => makeToken({ sub });
    await makeLink(await makeAccount({ status: 'deactivated' }), 'login-off');
    await makeLink(await makeAccount({ status: 'merged' }), 'login-merged');
    await makeLink(await makeAccount({ role: 'owner' }), 'login-owner');
    const before = await withoutCounters();
    const outcome = async (sub: string): Promise<unknown[]> =>
      problemOf(await signIn(undefined, await token(sub)));
    expect(await outcome('login-none')).toEqual([403, 'no_account']);
    expect(await outcome('login-off')).toEqual([403, 'account_deactivated']);
    expect(await outcome('login-merged')).toEqual([403, 'account_deactivated']);
    expect(await outcome('login-owner')).toEqual([401, 'token_invalid']);
    expect(await withoutCounters()).toEqual(before);
    expect(passwords.asked).toEqual([]);
  });

  it('is counted for each login: the 21st of a day is refused before Google is asked', async () => {
    for (let i = 0; i < 20; i += 1) expect((await signIn()).status).toBe(200);
    const response = await signIn();
    expect(response.headers.get('retry-after')).not.toBeNull();
    expect(await problemOf(response)).toEqual([429, 'rate_limited']);
    expect(passwords.asked).toHaveLength(20);
    expect((await rowsOf('counters')).map((row) => row['bucket'])).toEqual([`signin:${SUBJECT}`]);
  });

  it('is counted before the ledger is asked about the login, whoever it belongs to', async () => {
    const asked: string[] = [];
    given(withDb(beforeRead(HOT_STATEMENTS.authLink, () => Promise.resolve(asked.push('link')))));
    await setCounter(`signin:login-none`, 20);
    const response = await signIn(undefined, await makeToken({ sub: 'login-none' }));
    expect(await problemOf(response)).toEqual([429, 'rate_limited']);
    expect(asked).toEqual([]);
    expect(await problemOf(await signIn(undefined, 'a.b.c'))).toEqual([401, 'token_invalid']);
    expect(await rowsOf('counters')).toHaveLength(1);
  });

  it('asks Google again when the account changed in between, and counts once', async () => {
    const times = [PW, 'refused' as const];
    const answers: PasswordProvider = {
      ...passwords,
      passwordUpdatedAt: (token) => {
        passwords.asked.push(token);
        const at = times.shift() ?? PW;
        return Promise.resolve(at === 'refused' ? at : { at: at as number });
      },
    };
    // A reset, and the sign-in of the person who made it.
    const reset = (): Promise<unknown> =>
      env.LEDGER.prepare(
        'UPDATE accounts SET event_seq = event_seq + 1, session_epoch = session_epoch + 1',
      ).run();
    given({ ...withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, reset)), passwords: answers });
    expect(await problemOf(await signIn())).toEqual([401, 'token_invalid']);
    expect(passwords.asked).toHaveLength(2);
    expect(await rowsOf('devices')).toEqual([]);
    expect(await rowsOf('counters')).toMatchObject([{ bucket: `signin:${SUBJECT}`, n: 1 }]);
  });

  it('of a phone whose session ends in between is put off, and works at the next try', async () => {
    const guest = await makeDevice();
    const stolen = async (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE devices SET revoked_at = ?2 WHERE id = ?1')
        .bind(guest.id, TEST_EPOCH)
        .run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, stolen)));
    const response = await signIn(guest.cookie);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(response)).toEqual([409, 'busy']);
    expect(await rowsOf('devices')).toHaveLength(1);
    given();
    const cookie = cookieOf(await signIn(guest.cookie)) as string;
    expect(cookie.split('.')[0]).not.toBe(guest.id);
    expect(await deviceRow(guest.id)).toMatchObject({ kind: 'guest', revoked_at: TEST_EPOCH });
  });

  it('gives up with busy when the account changes twice, and logs a fixed code', async () => {
    const change = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE accounts SET event_seq = event_seq + 1').run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, change, 2)));
    const before = await rowsOf('devices');
    const response = await signIn();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(response)).toEqual([409, 'busy']);
    expect(await rowsOf('devices')).toEqual(before);
    expect(log.errors).toEqual([{ rid: '', name: 'InternalError', code: 'stale_account' }]);
  });
});

describe('two sign-ins in one moment', () => {
  it('leave two alerts', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const second = async (): Promise<unknown> => {
      given();
      return signIn();
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, second)));
    expect((await signIn()).status).toBe(200);
    expect((await jobsNow()).map(({ id }) => id).sort()).toEqual([
      `alert:${account}:1`,
      `alert:${account}:2`,
    ]);
    expect(await eventsOf(account)).toHaveLength(2);
  });

  it.each(['a guest', 'the account'])('on one phone of %s make one device', async (whose) => {
    const phone = await makeDevice(whose === 'a guest' ? {} : { account });
    let inner: string | undefined;
    const second = async (): Promise<unknown> => {
      given();
      return (inner = cookieOf(await signIn(phone.cookie)));
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, second)));
    const outer = await signIn(phone.cookie);
    // The cookie of the first one stays: this answer sets none.
    expect(outer.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(outer)).toEqual([409, 'busy']);
    expect(await rowsOf('devices')).toMatchObject([{ id: phone.id, account_id: account }]);
    expect(await eventsOf(account)).toHaveLength(1);
    expect(await lives(inner)).toEqual([200, null]);
  });

  it('that both see one reset raise the epoch once and leave both phones signed in', async () => {
    passwords = fakePasswords(PW + 5_000);
    const old = await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    let inner: string | undefined;
    const second = async (): Promise<unknown> => {
      given();
      return (inner = cookieOf(await signIn()));
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, second)));
    const outer = cookieOf(await signIn());
    expect((await rowsOf('accounts'))[0]).toMatchObject({
      session_epoch: 2,
      pw_updated_at: PW + 5_000,
    });
    const kinds = (await eventsOf(account)).map(([kind]) => kind);
    expect(kinds).toEqual(['password.changed', 'device.signin', 'device.signin']);
    expect(await lives(old.cookie)).toEqual([401, 'signed_out']);
    expect(await lives(inner)).toEqual([200, null]);
    expect(await lives(outer)).toEqual([200, null]);
  });
});

describe('a password that was reset', () => {
  it('signs out every other device and tells them on the way out', async () => {
    passwords = fakePasswords(PW + 1_001);
    given();
    const other = await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    await makeDevice({ account });
    await makeDevice({ account, endpoint: 'https://push.example.com/9', epoch: 0 });
    const stranger = await makeDevice({
      account: await makeAccount(),
      endpoint: 'https://push.example.com/2',
    });
    const response = await signIn();
    const cookie = cookieOf(response) as string;
    const [id = ''] = cookie.split('.');
    expect(await eventsOf(account)).toEqual([
      ['password.changed', id, { how: 'reset' }],
      ['device.signin', id, { m: 'password', f: 1, l: HERE }],
    ]);
    expect(await jobsNow()).toEqual([
      {
        id: `alert:${account}:1`,
        payload: {
          e: 'password.changed',
          l: HERE,
          subs: [{ endpoint: 'https://push.example.com/1', keys: { p256dh: 'key', auth: 'auth' } }],
        },
      },
    ]);
    expect(await deviceRow(other.id)).toMatchObject({
      push_endpoint: null,
      push_p256dh: null,
      push_auth: null,
    });
    expect((await deviceRow(stranger.id))['push_endpoint']).toBe('https://push.example.com/2');
    expect((await deviceRow(id))['session_epoch']).toBe(2);
    expect(await lives(other.cookie)).toEqual([401, 'signed_out']);
    expect(await lives(stranger.cookie)).toEqual([200, null]);
    expect(await lives(cookie)).toEqual([200, null]);
  });

  it('keeps the subscription of the device that signs in, and tells nobody else of it', async () => {
    passwords = fakePasswords(PW + 5_000);
    given();
    const known = await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const cookie = cookieOf(await signIn(known.cookie));
    expect(await deviceRow(known.id)).toMatchObject({
      push_endpoint: 'https://push.example.com/1',
      session_epoch: 2,
    });
    expect(await jobsNow()).toEqual([]);
    expect(await lives(cookie)).toEqual([200, null]);
  });

  it('is not one within a second, nor when the ledger knew no time', async () => {
    passwords = fakePasswords(PW + 1_000);
    given();
    const other = await makeDevice({ account });
    await signIn();
    expect((await rowsOf('accounts'))[0]).toMatchObject({ session_epoch: 1, pw_updated_at: PW });
    await setPasswordTime(account, null);
    passwords = fakePasswords(PW + 9_000);
    given();
    await signIn();
    expect((await rowsOf('accounts'))[0]).toMatchObject({
      session_epoch: 1,
      pw_updated_at: PW + 9_000,
    });
    expect((await eventsOf(account)).map(([kind]) => kind)).toEqual([
      'device.signin',
      'device.signin',
    ]);
    expect(await lives(other.cookie)).toEqual([200, null]);
  });
});

type Sent = { url: string; init: RequestInit };

/** Google's Identity Toolkit, answering one thing, and what was sent there. */
function google(answer: () => Response | Promise<Response>): {
  sent: Sent[];
  provider: ReturnType<typeof identityToolkit>;
} {
  const sent: Sent[] = [];
  const config = { ...parseConfig(env), environment: 'staging', firebaseApiKey: 'web key' };
  const send = async (url: string, init: RequestInit): Promise<Response> => {
    sent.push({ url, init });
    return answer();
  };
  return { sent, provider: identityToolkit(config, log, send) };
}

/** An answer of Google's with an error. */
const refusal = (status: number, message: string, reason?: string): Response =>
  Response.json(
    { error: { code: status, message, ...(reason ? { details: [{ reason }] } : {}) } },
    { status },
  );

describe('the lookup of a password', () => {
  it('sends the token with the Referer that the key asks for, and waits 5 seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { sent, provider } = google(() =>
      Response.json({ users: [{ localId: SUBJECT, passwordUpdatedAt: PW + 0.5 }] }),
    );
    given({ passwords: provider });
    const token = await makeToken();
    expect((await signIn(undefined, token)).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(
      'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=web%20key',
    );
    const { method, body, headers, redirect, signal } = sent[0]?.init ?? {};
    expect([method, body, redirect]).toEqual([
      'POST',
      JSON.stringify({ idToken: token }),
      'manual',
    ]);
    expect(new Headers(headers).get('referer')).toBe('http://localhost:5173/');
    expect(timeout).toHaveBeenCalledWith(5_000);
    expect(signal).toBe(timeout.mock.results[0]?.value);
    timeout.mockRestore();
  });

  it.each([
    ['INVALID_ID_TOKEN', () => refusal(400, 'INVALID_ID_TOKEN')],
    ['a reason after the code', () => refusal(400, 'INVALID_ID_TOKEN : SENTINEL')],
    ['TOKEN_EXPIRED', () => refusal(400, 'TOKEN_EXPIRED')],
    ['CREDENTIAL_TOO_OLD_LOGIN_AGAIN', () => refusal(400, 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN')],
    ['USER_NOT_FOUND', () => refusal(400, 'USER_NOT_FOUND')],
    ['USER_DISABLED', () => refusal(400, 'USER_DISABLED')],
    ['no user', () => Response.json({ kind: 'x' })],
    ['an empty list', () => Response.json({ users: [] })],
  ])('refuses the sign-in on %s', async (_, answer) => {
    const before = await withoutCounters();
    const add = vi.fn();
    given({
      passwords: google(answer).provider,
      usage: { add, flushDue: () => false } as never,
    });
    const response = await signIn();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(response)).toEqual([401, 'token_invalid']);
    expect(add).toHaveBeenCalledWith('signin_fail', 1);
    expect(await withoutCounters()).toEqual(before);
  });

  it.each<[string, () => Response | Promise<Response>, string]>([
    [
      'a blocked referrer',
      () => refusal(403, 'Requests from SENTINEL are blocked.', 'API_KEY_HTTP_REFERRER_BLOCKED'),
      'google_referrer_blocked',
    ],
    [
      'a bad key',
      () => refusal(400, 'API key not valid.', 'API_KEY_INVALID'),
      'google_key_invalid',
    ],
    ['a code nobody knows', () => refusal(400, 'SENTINEL'), 'google_refused'],
    ['the quota', () => refusal(429, 'INVALID_ID_TOKEN'), 'google_busy'],
    ['a fault of Google', () => refusal(500, 'INVALID_ID_TOKEN'), 'google_down'],
    ['a redirect', () => new Response(null, { status: 307 }), 'google_down'],
    ['no JSON', () => new Response('SENTINEL'), 'google_answer'],
    ['a user without a time', () => Response.json({ users: [{}] }), 'google_answer'],
    [
      'a time of text',
      () => Response.json({ users: [{ passwordUpdatedAt: 'SENTINEL' }] }),
      'google_answer',
    ],
    [
      'a timeout',
      () => Promise.reject(new DOMException('SENTINEL', 'TimeoutError')),
      'google_unreachable',
    ],
    ['no network', () => Promise.reject(new Error('SENTINEL')), 'google_unreachable'],
  ])('puts the sign-in off on %s', async (_, answer, code) => {
    const before = await withoutCounters();
    const add = vi.fn();
    given({
      passwords: google(answer).provider,
      usage: { add, flushDue: () => false } as never,
    });
    const response = await signIn();
    expect(response.headers.get('retry-after')).toBe('5');
    expect(await problemOf(response)).toEqual([503, 'upstream_unavailable']);
    expect(add).not.toHaveBeenCalledWith('signin_fail', 1);
    expect(await withoutCounters()).toEqual(before);
    expect(await rowsOf('counters')).toMatchObject([{ bucket: `signin:${SUBJECT}`, n: 1 }]);
    expect(log.errors).toEqual([{ rid: '', name: 'UpstreamError', code }]);
    expect(JSON.stringify([log.requests, log.errors])).not.toContain('SENTINEL');
  });

  it('goes to the local emulator only with its settings', async () => {
    const sent: string[] = [];
    const send = (url: string): Promise<Response> => {
      sent.push(url);
      return Promise.resolve(Response.json({ users: [{ passwordUpdatedAt: PW }] }));
    };
    const config = parseConfig(env);
    given({ env: config, passwords: identityToolkit(config, log, send) });
    expect((await signIn(undefined, emulatorToken())).status).toBe(200);
    const other = identityToolkit({ ...config, firebaseProjectId: 'pitchkin-x' }, log, send);
    await other.passwordUpdatedAt('t');
    expect(sent).toEqual([
      'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:lookup?key=local',
      'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=',
    ]);
  });
});

describe('the calls to other services', () => {
  it('are in the line of the request that made them, also those after its answer', async () => {
    const hosts: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      hosts.push(url.host);
      if (url.host === 'www.googleapis.com') return Promise.resolve(Response.json(JWKS));
      if (url.host === 'api.pwnedpasswords.com') return Promise.reject(new Error('down'));
      return Promise.resolve(Response.json({ users: [{ passwordUpdatedAt: PW }] }));
    };
    // The parts of the Worker itself, down to the runtime's fetch.
    overrideDeps({ log, clock: testClock(TEST_EPOCH) });
    try {
      expect((await signIn()).status).toBe(200);
      expect((await signIn()).status).toBe(200);
      await post('/api/auth/reset', { email: 'ana@example.com', locale: 'en' });
      await post('/api/auth/pwned-range', { prefix: 'A1B2C' });
      await signIn(undefined, 'a.b.c');
    } finally {
      globalThis.fetch = real;
    }
    const google = '127.0.0.1:9099';
    // The keys of the tokens are kept for the sign-ins that follow.
    expect(hosts).toEqual(['www.googleapis.com', google, google, google, 'api.pwnedpasswords.com']);
    expect(log.requests.map(({ ext }) => ext)).toEqual([2, 1, 1, 1, 0]);
  });
});

describe('the budget', () => {
  it('of a sign-in on a known device holds', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const known = await makeDevice({ account });
    await signIn();
    await expectBudget('POST /api/auth/signin#known', given, () => signIn(known.cookie));
    await expectBudget('POST /api/auth/signin#new', given, () => signIn());
    passwords = fakePasswords(PW + 5_000);
    await expectBudget('POST /api/auth/signin#reset', given, () => signIn());
  });
});
