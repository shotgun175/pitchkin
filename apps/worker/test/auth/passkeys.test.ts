import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openChallenge, sealChallenge, type Challenge } from '../../src/auth/challenge-cookie';
import { sha256 } from '../../src/auth/keys';
import { overrideDeps, type Deps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { fromB64url, toB64url } from '../../src/ports/b64';
import { claimsNothing, passkeyLibrary } from '../../src/ports/passkeys';
import registration257 from '../fixtures/webauthn/registration-257.json';
import registration7 from '../fixtures/webauthn/registration-7.json';
import registration8 from '../fixtures/webauthn/registration-8.json';
import signIn1 from '../fixtures/webauthn/signin-1.json';
import signIn2 from '../fixtures/webauthn/signin-2.json';
import { Authenticator, storePasskey, type AnswerOptions } from '../helpers/authenticator';
import { dumpAll } from '../helpers/db';
import { fakeRateLimit, memoryLogger } from '../helpers/fakes';
import { call, problemOf } from '../helpers/request';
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
import { withTokens } from '../helpers/tokens';
import { makeAccount, makeDevice, tagOf } from '../helpers/world';

const OPTIONS = '/api/auth/passkey/options';
const VERIFY = '/api/auth/passkey/verify';
const MADE = TEST_EPOCH - 60_000;
const LABEL = 'Browser';
const config = parseConfig(env);

const phone = await Authenticator.create();
let log = memoryLogger();
let counted: unknown[] = [];
let account = '';

/** Replaces some parts beside the fixed time, the log and the counts of the day. */
function given(partial: Partial<Deps> = {}): void {
  const add = (metric: string, n: number): void => {
    if (!/^(d1_|requests)/.test(metric)) counted.push([metric, n]);
  };
  const usage = { add, flushDue: () => false } as never;
  withTokens({ log, clock: testClock(TEST_EPOCH), usage, ...partial });
}
beforeEach(async () => {
  log = memoryLogger();
  counted = [];
  await emptyLedger();
  account = await makeAccount();
  await storePasskey(account, phone);
  given();
});
afterEach(() => overrideDeps(null));

type Purpose = Challenge['p'];
/** The cookie of a ceremony that a test does not start through the route. */
async function ceremony(c: string, p: Purpose, more: Partial<Challenge> = {}): Promise<string> {
  const line = await sealChallenge(
    config,
    { c, p, d: null, a: null, i: null, ...more },
    TEST_EPOCH,
  );
  return line.slice(5).split(';')[0] ?? '';
}

/** Sends the answer of a passkey with its cookies. */
const send = (
  purpose: Purpose,
  response: unknown,
  cookies: { challenge?: string; session?: string | undefined },
  more: object = {},
): Promise<Response> => {
  const { challenge, session } = cookies;
  const cookie = [
    ...(session === undefined ? [] : [`pk_s=${session}`]),
    ...(challenge === undefined ? [] : [`pk_c=${challenge}`]),
  ].join('; ');
  return call(VERIFY, {
    method: 'POST',
    body: { purpose, response, locale: 'es', ...more },
    headers: { cookie: cookie === '' ? null : cookie },
  });
};

/** The challenge of a test, a new one each time. */
let n = 0;
const newChallenge = (): string => toB64url(seededRng(++n).fill(new Uint8Array(32)));

/** Signs in with a passkey through a ceremony of its own. */
async function signIn(
  session?: { id: string; cookie: string },
  o: Partial<AnswerOptions> = {},
  purpose: Purpose = 'signin',
  who: string | null = null,
  by = phone,
): Promise<Response> {
  const challenge = newChallenge();
  const cookie = await ceremony(challenge, purpose, { d: session?.id ?? null, a: who });
  const answer = await by.signIn({ challenge, ...o });
  return send(purpose, answer, { challenge: cookie, session: session?.cookie });
}

/** Adds a passkey on a device through a ceremony of its own. */
async function add(
  device: { id: string; cookie: string },
  by: Authenticator,
  o: Partial<AnswerOptions> = {},
  more: Partial<Challenge> = {},
): Promise<Response> {
  const challenge = newChallenge();
  const cookie = await ceremony(challenge, 'add', { d: device.id, a: account, ...more });
  const answer = await by.register({ challenge, ...o });
  return send('add', answer, { challenge: cookie, session: device.cookie }, { label: 'My phone' });
}

/** The cookies an answer sets, by name. */
const cookieNames = (response: Response): string[] =>
  response.headers.getSetCookie().map((line) => line.split('=')[0] ?? '');
const CLEARED = 'pk_c=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict';

describe('the passkeys of a real browser', () => {
  const library = passkeyLibrary(config);

  it.each([
    [-8, registration8],
    [-7, registration7],
    [-257, registration257],
  ])('register with algorithm %i', async (alg, { challenge, response }) => {
    const made = await library.verifyRegistration({ response, challenge });
    expect(made).toEqual({
      credentialId: response.id,
      publicKey: expect.any(Uint8Array) as unknown,
      alg,
      signCount: 1,
      transports: ['internal'],
      aaguid: '01020304-0506-0708-0102-030405060708',
      backedUp: false,
    });
    expect(await library.verifyRegistration({ response, challenge: newChallenge() })).toBeNull();
  });

  it('sign in twice, and a count that went back is told apart from a bad answer', async () => {
    const { credentialId: id, publicKey } = (await library.verifyRegistration(registration7)) ?? {
      credentialId: '',
      publicKey: new Uint8Array(),
    };
    const check = (given: typeof signIn1, signCount: number): Promise<unknown> =>
      library.verifyAuthentication({ ...given, credential: { id, publicKey, signCount } });
    expect(await check(signIn1, 1)).toEqual({ newCount: 2 });
    expect(await check(signIn2, 2)).toEqual({ newCount: 3 });
    expect(await check(signIn2, 3)).toBe('counter');
    expect(await check(signIn1, 3)).toBe('counter');
    expect(await check({ ...signIn1, challenge: signIn2.challenge }, 1)).toBeNull();
    const { signature } = signIn2.response.response;
    const other = { ...signIn1.response, response: { ...signIn1.response.response, signature } };
    // A bad signature is never an alarm about the count.
    for (const count of [1, 9])
      expect(await check({ ...signIn1, response: other } as typeof signIn1, count)).toBeNull();
  });
});

describe('the options', () => {
  /** Starts a ceremony. */
  const start = (purpose: Purpose, cookie?: string): Promise<Response> =>
    post(OPTIONS, { purpose }, cookie);
  /** What the cookie of an answer holds. */
  const opened = async (response: Response): Promise<Challenge | null> => {
    const [line = ''] = response.headers.getSetCookie();
    return openChallenge(config, line.slice(5).split(';')[0] ?? '', TEST_EPOCH);
  };

  it('for a sign-in name no passkey and need no session', async () => {
    const before = await withoutCounters();
    const response = await start('signin');
    const { options } = (await response.clone().json()) as { options: Record<string, unknown> };
    expect(options).toMatchObject({
      rpId: 'localhost',
      allowCredentials: [],
      userVerification: 'required',
      timeout: 300_000,
    });
    expect(fromB64url(options['challenge'] as string)).toHaveLength(32);
    expect(await opened(response)).toEqual({
      c: options['challenge'],
      p: 'signin',
      d: null,
      a: null,
      i: null,
    });
    expect(await withoutCounters()).toEqual(before);
    const guest = await makeDevice();
    expect(await opened(await start('signin', guest.cookie))).toMatchObject({
      p: 'signin',
      d: guest.id,
      a: null,
    });
  });

  it('for a new passkey hold what the design fixes', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const response = await start('add', device.cookie);
    const { options } = (await response.clone().json()) as { options: Record<string, unknown> };
    expect(options).toMatchObject({
      rp: { name: 'Pitchkin', id: 'localhost' },
      user: { name: 'Ana', displayName: 'Ana' },
      pubKeyCredParams: [-8, -7, -257].map((alg) => ({ alg, type: 'public-key' })),
      timeout: 300_000,
      attestation: 'none',
      excludeCredentials: [{ id: phone.id, type: 'public-key' }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const { id } = options['user'] as { id: string };
    const hex = Array.from(fromB64url(id) ?? [], (byte) => byte.toString(16).padStart(2, '0'));
    expect(hex.join('')).toBe(account.replaceAll('-', ''));
    expect(await opened(response)).toEqual({
      c: options['challenge'],
      p: 'add',
      d: device.id,
      a: account,
      i: null,
    });
  });

  it('need the session that the purpose asks for', async () => {
    const guest = await makeDevice();
    const stale = await makeDevice({ account, authAt: TEST_EPOCH - 600_001 });
    const outcome = async (purpose: Purpose, cookie?: string): Promise<unknown[]> =>
      problemOf(await start(purpose, cookie));
    expect(await outcome('add')).toEqual([401, 'signed_out']);
    expect(await outcome('add', guest.cookie)).toEqual([403, 'forbidden']);
    expect(await outcome('add', stale.cookie)).toEqual([403, 'fresh_signin_required']);
    expect(await outcome('fresh')).toEqual([401, 'signed_out']);
    expect(await outcome('fresh', guest.cookie)).toEqual([403, 'forbidden']);
    expect(await outcome('fresh', stale.cookie)).toEqual([200, null]);
    expect(await outcome('signup')).toEqual([404, 'invite_invalid']);
  });
});

describe('signing in with a passkey', () => {
  it('on a new phone makes a device', async () => {
    const response = await signIn();
    const [id = ''] = (cookieOf(response) ?? '').split('.');
    expect(await response.clone().json()).toEqual({
      account: { id: account, name: 'Ana' },
      fresh: true,
      me: { account, tag: await tagOf(id) },
    });
    expect(response.headers.getSetCookie()[0]).toBe(CLEARED);
    expect(await deviceRow(id)).toMatchObject({
      kind: 'account',
      account_id: account,
      auth_at: TEST_EPOCH,
      locale: 'es',
      session_epoch: 1,
    });
    expect(await eventsOf(account)).toEqual([
      ['device.signin', id, { m: 'passkey', f: 1, pa: MADE, l: LABEL }],
    ]);
    expect((await rowsOf('passkeys'))[0]).toMatchObject({
      sign_count: 0,
      last_used_at: TEST_EPOCH,
    });
    expect(counted).toEqual([]);
  });

  it('on a known phone keeps the device, and a guest keeps its places', async () => {
    const guest = await makeDevice();
    const first = cookieOf(await signIn(guest)) ?? '';
    expect(first.split('.')[0]).toBe(guest.id);
    const second = cookieOf(await signIn({ id: guest.id, cookie: first })) ?? '';
    expect(second.split('.')[0]).toBe(guest.id);
    expect(second).not.toBe(first);
    expect(await rowsOf('devices')).toHaveLength(1);
    const other = await makeDevice({ account: await makeAccount() });
    expect(await problemOf(await signIn(other))).toEqual([409, 'already_signed_in']);
  });

  it('on the phone of a guest tells the other devices: anybody can begin as one', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    expect((await signIn(await makeDevice())).status).toBe(200);
    expect(await jobsNow()).toEqual([
      { id: `alert:${account}:1`, payload: { e: 'device.signin', l: LABEL } },
    ]);
  });

  it('goes 20 times a day for an account, on any device, and the 21st stores nothing', async () => {
    const device = await makeDevice({ account });
    let session = device.cookie;
    for (let i = 0; i < 10; i += 1) {
      expect((await signIn()).status).toBe(200);
      const fresh = await signIn({ id: device.id, cookie: session }, {}, 'fresh', account);
      expect(fresh.status).toBe(200);
      session = cookieOf(fresh) ?? '';
    }
    const before = await dumpAll();
    const refused = await signIn();
    expect(refused.headers.get('retry-after')).toBe('86400');
    expect(await problemOf(refused)).toEqual([429, 'rate_limited']);
    const known = { id: device.id, cookie: session };
    expect(await problemOf(await signIn(known, {}, 'fresh', account))).toEqual([
      429,
      'rate_limited',
    ]);
    expect(await dumpAll()).toEqual(before);
    // Another account has a day of its own, and so has a password.
    const other = await Authenticator.create();
    await storePasskey(await makeAccount(), other);
    expect((await signIn(undefined, {}, 'signin', null, other)).status).toBe(200);
    expect((await rowsOf('counters')).map(({ bucket }) => String(bucket))).toContain(
      `passkey:${account}`,
    );
  }, 60_000);

  it('goes 20 times a day also with a count that went back, which writes to the history', async () => {
    const old = await Authenticator.create();
    await storePasskey(account, old, 5);
    const statuses = [];
    for (let i = 0; i < 20; i += 1)
      statuses.push((await signIn(undefined, { count: 1 }, 'signin', null, old)).status);
    expect(new Set(statuses)).toEqual(new Set([401]));
    const before = await dumpAll();
    const refused = await signIn(undefined, { count: 1 }, 'signin', null, old);
    expect(await problemOf(refused)).toEqual([429, 'rate_limited']);
    expect(await dumpAll()).toEqual(before);
    expect(await eventsOf(account)).toHaveLength(20);
    // The day is that of the account: its other passkey has none of its own.
    expect(await problemOf(await signIn())).toEqual([429, 'rate_limited']);
    expect(await dumpAll()).toEqual(before);
  }, 60_000);

  it('is not counted before the answer was checked', async () => {
    const stranger = await Authenticator.create();
    const challenge = newChallenge();
    const cookie = await ceremony(challenge, 'signin');
    const answer = { ...(await stranger.signIn({ challenge })), id: phone.id, rawId: phone.id };
    expect((await send('signin', answer, { challenge: cookie })).status).toBe(401);
    expect(await rowsOf('counters')).toEqual([]);
  });

  it('takes the same answer once, on a new phone and on a known one', async () => {
    for (const session of [undefined, await makeDevice()]) {
      const challenge = newChallenge();
      const cookie = await ceremony(challenge, 'signin', { d: session?.id ?? null });
      const answer = await phone.signIn({ challenge });
      const first = await send('signin', answer, { challenge: cookie, session: session?.cookie });
      expect(first.status).toBe(200);
      const again = session && cookieOf(first);
      const before = await withoutCounters();
      const second = await send('signin', answer, { challenge: cookie, session: again });
      expect(second.headers.getSetCookie()).toEqual([CLEARED]);
      expect(await problemOf(second)).toEqual([401, 'challenge_invalid']);
      expect(await withoutCounters()).toEqual(before);
    }
  });

  it('takes an answer once on a device that finished others since', async () => {
    const device = await makeDevice({ account });
    const challenge = newChallenge();
    const cookie = await ceremony(challenge, 'fresh', { d: device.id, a: account });
    const answer = await phone.signIn({ challenge });
    let session = cookieOf(
      await send('fresh', answer, { challenge: cookie, session: device.cookie }),
    );
    const next = await signIn({ id: device.id, cookie: session ?? '' }, {}, 'fresh', account);
    session = cookieOf(next);
    const before = await withoutCounters();
    const again = await send('fresh', answer, { challenge: cookie, session });
    expect(await problemOf(again)).toEqual([401, 'challenge_invalid']);
    expect(await withoutCounters()).toEqual(before);
  });

  it('remembers a used challenge by its hash alone, with a device and without', async () => {
    for (const session of [undefined, await makeDevice()]) {
      await env.LEDGER.prepare('DELETE FROM counters').run();
      const challenge = newChallenge();
      const cookie = await ceremony(challenge, 'signin', { d: session?.id ?? null });
      const answer = await phone.signIn({ challenge });
      await send('signin', answer, { challenge: cookie, session: session?.cookie });
      const hash = toB64url(await sha256(challenge));
      const used = (await rowsOf('counters')).filter((row) =>
        String(row['bucket']).startsWith('wa:'),
      );
      expect(used).toEqual([
        { bucket: `wa:${hash}`, window_start: 0, n: 1, expires_at: TEST_EPOCH + 300_000 },
      ]);
    }
  });

  it('is refused when the count went back, and the history says so', async () => {
    expect((await signIn(undefined, { count: 2 })).status).toBe(200);
    const events = await eventsOf(account);
    const devices = await rowsOf('devices');
    for (const count of [1, 2, 0]) {
      const response = await signIn(undefined, { count });
      expect(response.headers.getSetCookie()).toEqual([CLEARED]);
      expect(await problemOf(response)).toEqual([401, 'passkey_invalid']);
    }
    const refused = ['passkey.refused', null, { pa: MADE, l: LABEL }];
    expect(await eventsOf(account)).toEqual([...events, refused, refused, refused]);
    expect(counted.filter((each) => String(each).startsWith('wa_'))).toHaveLength(3);
    expect(await rowsOf('devices')).toEqual(devices);
    expect((await rowsOf('passkeys'))[0]).toMatchObject({ sign_count: 2 });
    expect((await signIn(undefined, { count: 3 })).status).toBe(200);
  });

  it('names the device whose count went back in the history', async () => {
    await env.LEDGER.prepare('UPDATE passkeys SET sign_count = 5').run();
    const [mine, guest] = [await makeDevice({ account }), await makeDevice()];
    await signIn(mine, { count: 1 }, 'fresh', account);
    await signIn(guest, { count: 1 });
    expect((await eventsOf(account)).map(([kind, device]) => [kind, device])).toEqual([
      ['passkey.refused', mine.id],
      ['passkey.refused', guest.id],
    ]);
  });

  it('counts an answer with an old count once, however often it is sent', async () => {
    await signIn(undefined, { count: 5 });
    const guest = await makeDevice();
    for (const session of [undefined, guest]) {
      counted = [];
      const challenge = newChallenge();
      const cookie = await ceremony(challenge, 'signin', { d: session?.id ?? null });
      const answer = await phone.signIn({ challenge, count: 4 });
      const again = (): Promise<Response> =>
        send('signin', answer, { challenge: cookie, session: session?.cookie });
      expect(await problemOf(await again())).toEqual([401, 'passkey_invalid']);
      const events = await eventsOf(account);
      expect(await problemOf(await again())).toEqual([401, 'challenge_invalid']);
      expect(await eventsOf(account)).toEqual(events);
      expect(counted.filter((each) => String(each).startsWith('wa_'))).toHaveLength(1);
    }
    expect((await deviceRow(guest.id))['kind']).toBe('guest');
  });

  it.each<[string, Partial<AnswerOptions>]>([
    ['another origin', { origin: 'http://localhost:5174' }],
    ['a sibling host', { origin: 'https://evil.pitchkin.workers.dev' }],
    ['another relying party', { rpId: 'example.com' }],
    ['a registration for a sign-in', { type: 'webauthn.create' }],
    ['nobody present', { flags: 4 }],
    ['nobody verified', { flags: 1 }],
    ['another challenge', { challenge: 'AAAA' }],
  ])('is refused with %s, and writes nothing', async (_, o) => {
    const before = await withoutCounters();
    const response = await signIn(undefined, o);
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    expect(await problemOf(response)).toEqual([401, 'passkey_invalid']);
    expect(await withoutCounters()).toEqual(before);
    expect(await rowsOf('counters')).toEqual([]);
    expect(counted).toEqual([['signin_fail', 1]]);
  });

  it('is refused for a passkey nobody has, and for the key of another passkey', async () => {
    const other = await Authenticator.create();
    expect(await problemOf(await signIn(undefined, {}, 'signin', null, other))).toEqual([
      401,
      'passkey_invalid',
    ]);
    await storePasskey(account, { id: other.id, publicKey: phone.publicKey });
    expect(await problemOf(await signIn(undefined, {}, 'signin', null, other))).toEqual([
      401,
      'passkey_invalid',
    ]);
  });

  it('writes nothing for 20 junk bodies', async () => {
    const challenge = newChallenge();
    const cookie = await ceremony(challenge, 'signin');
    const good = await phone.signIn({ challenge });
    const inner = good['response'] as Record<string, unknown>;
    const junk: unknown[] = [
      {},
      { id: 1 },
      { id: '' },
      { id: 'a b' },
      { id: 'A'.repeat(5_000) },
      { id: phone.id },
      { ...good, rawId: 'x' },
      { ...good, type: 'password' },
      { ...good, response: null },
      { ...good, response: [] },
      { ...good, response: 'SENTINEL' },
      { ...good, response: { ...inner, clientDataJSON: 1 } },
      { ...good, response: { ...inner, clientDataJSON: '!!' } },
      { ...good, response: { ...inner, clientDataJSON: toB64url(new Uint8Array(9)) } },
      { ...good, response: { ...inner, authenticatorData: '' } },
      { ...good, response: { ...inner, authenticatorData: 'AAAA' } },
      { ...good, response: { ...inner, signature: '' } },
      { ...good, response: { ...inner, signature: 'AAAA' } },
      { ...good, response: { ...inner, signature: {} } },
      { ...good, response: { ...inner, userHandle: 5 } },
    ];
    expect(junk).toHaveLength(20);
    const before = await withoutCounters();
    for (const response of junk)
      expect(await problemOf(await send('signin', response, { challenge: cookie }))).toEqual([
        401,
        'passkey_invalid',
      ]);
    expect(await withoutCounters()).toEqual(before);
    expect(await rowsOf('counters')).toEqual([]);
    expect(log.requests.every(({ rw }) => rw === 0)).toBe(true);
    expect(log.errors).toEqual([]);
    expect(JSON.stringify(log.requests)).not.toContain('SENTINEL');
  });

  it('is 403 for an account that was deactivated', async () => {
    const off = await makeAccount({ status: 'deactivated' });
    const other = await Authenticator.create();
    await storePasskey(off, other);
    const response = await signIn(undefined, {}, 'signin', null, other);
    expect(await problemOf(response)).toEqual([403, 'account_deactivated']);
    expect(await eventsOf(off)).toEqual([]);
  });

  it('succeeds at the second try when the account gained an event in between', async () => {
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const change = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE accounts SET event_seq = event_seq + 1').run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, change)));
    const challenge = newChallenge();
    const cookie = await ceremony(challenge, 'signin');
    const answer = await phone.signIn({ challenge });
    expect((await send('signin', answer, { challenge: cookie })).status).toBe(200);
    expect((await jobsNow()).map(({ id }) => id)).toEqual([`alert:${account}:2`]);
    // Two tries of one sign-in are one of the 20 that a day has.
    const used = (await rowsOf('counters')).filter(({ bucket }) =>
      String(bucket).startsWith('passkey:'),
    );
    expect(used).toMatchObject([{ bucket: `passkey:${account}`, n: 1 }]);
    given();
    expect(await problemOf(await send('signin', answer, { challenge: cookie }))).toEqual([
      401,
      'challenge_invalid',
    ]);
    expect(await jobsNow()).toHaveLength(1);
    expect(log.errors).toEqual([]);
  });

  it('takes one answer sent twice in one moment for one sign-in', async () => {
    const challenge = newChallenge();
    const cookie = await ceremony(challenge, 'signin');
    const answer = await phone.signIn({ challenge });
    let inner = 0;
    const twin = async (): Promise<void> => {
      given();
      inner = (await send('signin', answer, { challenge: cookie })).status;
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, twin)));
    const outer = await send('signin', answer, { challenge: cookie });
    expect(inner).toBe(200);
    expect(await problemOf(outer)).toEqual([401, 'challenge_invalid']);
    expect(await rowsOf('devices')).toHaveLength(1);
  });

  it('makes one device when a phone finishes two ceremonies at once', async () => {
    const guest = await makeDevice();
    let inner = 0;
    const twin = async (): Promise<void> => {
      given();
      inner = (await signIn(guest)).status;
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, twin)));
    const outer = await signIn(guest);
    expect(inner).toBe(200);
    expect(outer.headers.getSetCookie()).toEqual([CLEARED]);
    expect(await problemOf(outer)).toEqual([401, 'challenge_invalid']);
    expect(await rowsOf('devices')).toMatchObject([{ id: guest.id }]);
  });

  it('gives up with busy when the account changes twice', async () => {
    const change = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE accounts SET event_seq = event_seq + 1').run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, change, 2)));
    expect(await problemOf(await signIn())).toEqual([409, 'busy']);
    expect(log.errors.map(({ code }) => code)).toEqual(['stale_account']);
    expect(await rowsOf('devices')).toEqual([]);
  });
});

describe('the cookie of a ceremony', () => {
  it('must be there, for the same purpose and for the device that sends it', async () => {
    const [guest, other] = [await makeDevice(), await makeDevice()];
    const challenge = newChallenge();
    const answer = await phone.signIn({ challenge });
    const outcome = async (
      cookie: string | undefined,
      session?: string,
      purpose: Purpose = 'signin',
    ): Promise<unknown[]> => {
      const cookies = { ...(cookie === undefined ? {} : { challenge: cookie }), session };
      const response = await send(purpose, answer, cookies);
      expect(response.headers.getSetCookie()).toEqual([CLEARED]);
      return problemOf(response);
    };
    const refused = [401, 'challenge_invalid'];
    const before = await withoutCounters();
    expect(await outcome(undefined)).toEqual(refused);
    expect(await outcome('x.y.z')).toEqual(refused);
    expect(await outcome(await ceremony(challenge, 'fresh'))).toEqual(refused);
    expect(await outcome(await ceremony(challenge, 'signup'))).toEqual(refused);
    // Made without a session, or for another phone, or the session ended since.
    expect(await outcome(await ceremony(challenge, 'signin'), guest.cookie)).toEqual(refused);
    const forOther = await ceremony(challenge, 'signin', { d: other.id });
    expect(await outcome(forOther, guest.cookie)).toEqual(refused);
    expect(await outcome(forOther)).toEqual(refused);
    expect(await withoutCounters()).toEqual(before);
    expect(counted).toHaveLength(7);
  });

  it('of another account proves and adds nothing', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const other = await makeAccount();
    const refused = [401, 'challenge_invalid'];
    expect(await problemOf(await signIn(device, {}, 'fresh', other))).toEqual(refused);
    expect(await problemOf(await signIn(device, {}, 'fresh', null))).toEqual(refused);
    const made = await Authenticator.create();
    expect(await problemOf(await add(device, made, {}, { a: other }))).toEqual(refused);
    expect(await rowsOf('passkeys')).toHaveLength(1);
  });
});

describe('a fresh sign-in with a passkey', () => {
  it('sets when the person last proved who they are', async () => {
    const device = await makeDevice({ account, authAt: null });
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const response = await signIn(device, {}, 'fresh', account);
    expect(response.status).toBe(200);
    expect(cookieNames(response)).toEqual(['pk_c', 'pk_s']);
    // The language of the device stays, whatever the request says.
    expect(await deviceRow(device.id)).toMatchObject({ auth_at: TEST_EPOCH, locale: 'en' });
    expect(await jobsNow()).toEqual([]);
  });

  it('takes no passkey of another account, and needs a session', async () => {
    const device = await makeDevice({ account });
    const other = await Authenticator.create();
    await storePasskey(await makeAccount(), other);
    const before = await withoutCounters();
    const response = await signIn(device, {}, 'fresh', account, other);
    expect(await problemOf(response)).toEqual([403, 'forbidden']);
    expect(await withoutCounters()).toEqual(before);
    expect(await problemOf(await signIn(undefined, {}, 'fresh', account))).toEqual([
      401,
      'challenge_invalid',
    ]);
  });
});

describe('adding a passkey', () => {
  it('stores it, tells the other devices and leaves the session alone', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH - 5_000 });
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    const made = await Authenticator.create();
    const before = await deviceRow(device.id);
    const response = await add(device, made, { count: 7 });
    expect(await response.clone().json()).toEqual({
      account: { id: account, name: 'Ana' },
      fresh: true,
      me: { account, tag: await tagOf(device.id) },
    });
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    const row = (await rowsOf('passkeys')).find((each) => each['credential_id'] === made.id);
    expect(row).toEqual({
      credential_id: made.id,
      account_id: account,
      public_key: Array.from(made.publicKey),
      alg: -8,
      sign_count: 7,
      transports: '["internal"]',
      aaguid: '00000000-0000-0000-0000-000000000000',
      backed_up: 0,
      label: 'My phone',
      created_at: TEST_EPOCH,
      last_used_at: null,
    });
    expect(await deviceRow(device.id)).toEqual(before);
    expect(await eventsOf(account)).toEqual([['passkey.added', device.id, { l: LABEL }]]);
    expect(await jobsNow()).toEqual([
      { id: `alert:${account}:1`, payload: { e: 'passkey.added', l: LABEL } },
    ]);
    // It works from now on.
    expect((await signIn(undefined, { count: 8 }, 'signin', null, made)).status).toBe(200);
  });

  it('needs a sign-in of the last 10 minutes, also when the ceremony began in time', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH - 600_001 });
    const response = await add(device, await Authenticator.create());
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    expect(await problemOf(response)).toEqual([403, 'fresh_signin_required']);
    expect(await rowsOf('passkeys')).toHaveLength(1);
  });

  it('that a network brings twice is never told of a bad name the second time', async () => {
    // Only after that the app has the phone forget the new passkey, which must open no account then.
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const challenge = newChallenge();
    const cookie = await ceremony(challenge, 'add', { d: device.id, a: account });
    const answer = await (await Authenticator.create()).register({ challenge });
    const cookies = { challenge: cookie, session: device.cookie };
    const once = (): Promise<Response> => send('add', answer, cookies, { label: 'My phone' });
    const code = async (): Promise<unknown> => (await problemOf(await once()))[1];
    expect((await once()).status).toBe(200);
    expect(await code()).toBe('challenge_invalid');
    given({ rate: fakeRateLimit(false) });
    expect(await code()).toBe('rate_limited');
    // These two are why a new passkey stays on the phone after them.
    const change = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE accounts SET event_seq = event_seq + 1').run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, change, 2)));
    expect(await code()).toBe('busy');
    await env.LEDGER.prepare('UPDATE devices SET auth_at = ?1')
      .bind(TEST_EPOCH - 600_001)
      .run();
    given();
    expect(await code()).toBe('fresh_signin_required');
    expect(await rowsOf('passkeys')).toHaveLength(2);
  });

  it('takes one answer once, and no passkey that is there already', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const made = await Authenticator.create();
    const challenge = newChallenge();
    const cookie = await ceremony(challenge, 'add', { d: device.id, a: account });
    const answer = await made.register({ challenge });
    const once = (): Promise<Response> =>
      send('add', answer, { challenge: cookie, session: device.cookie });
    expect((await once()).status).toBe(200);
    expect(await problemOf(await once())).toEqual([401, 'challenge_invalid']);
    expect(await problemOf(await add(device, made))).toEqual([401, 'challenge_invalid']);
    expect(await rowsOf('passkeys')).toHaveLength(2);
    expect(await eventsOf(account)).toHaveLength(1);
  });

  it.each<[string, Partial<AnswerOptions>]>([
    ['another origin', { origin: 'http://localhost' }],
    ['another relying party', { rpId: 'example.com' }],
    ['a sign-in for a registration', { type: 'webauthn.get' }],
    ['nobody verified', { flags: 1 }],
    // Attestation formats are never parsed, so nothing here follows a certificate.
    ['a packed attestation without its statement', { fmt: 'packed' }],
    ['an attestation of a security key', { fmt: 'fido-u2f' }],
    ['an attestation of Apple', { fmt: 'apple' }],
    ['an attestation of a TPM', { fmt: 'tpm' }],
  ])('is refused with %s, and writes nothing', async (_, o) => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const before = await withoutCounters();
    const response = await add(device, await Authenticator.create(), o);
    expect(await problemOf(response)).toEqual([401, 'passkey_invalid']);
    expect(await withoutCounters()).toEqual(before);
  });

  it('adds nothing on a session that a password change ended in between', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const bump = (): Promise<unknown> =>
      env.LEDGER.prepare(
        'UPDATE accounts SET session_epoch = session_epoch + 1, event_seq = event_seq + 1',
      ).run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, bump)));
    const response = await add(device, await Authenticator.create());
    expect(await problemOf(response)).toEqual([401, 'signed_out']);
    expect(await rowsOf('passkeys')).toHaveLength(1);
  });

  it('adds nothing on a session that ended while its request was read', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const bump = (): Promise<unknown> =>
      env.LEDGER.prepare(
        'UPDATE accounts SET session_epoch = session_epoch + 1, event_seq = event_seq + 1',
      ).run();
    given(withDb(beforeRead(HOT_STATEMENTS.accountById, bump)));
    const response = await add(device, await Authenticator.create());
    expect(await problemOf(response)).toEqual([401, 'signed_out']);
    expect(await rowsOf('passkeys')).toHaveLength(1);
  });

  it('succeeds at the second try when the account gained an event in between', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    const change = (): Promise<unknown> =>
      env.LEDGER.prepare('UPDATE accounts SET event_seq = event_seq + 1').run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardEventSeq, change)));
    expect((await add(device, await Authenticator.create())).status).toBe(200);
    expect(await rowsOf('passkeys')).toHaveLength(2);
  });
});

describe('an attestation', () => {
  /** The attestation object of an answer. */
  const attested = async (o: Partial<AnswerOptions>): Promise<string> => {
    const answer = await phone.register({ challenge: 'AAAA', ...o });
    return (answer['response'] as { attestationObject: string }).attestationObject;
  };

  it('reaches the library only when it says nothing of the authenticator', async () => {
    expect(claimsNothing(await attested({}))).toBe(true);
    expect(claimsNothing(await attested({ fmt: 'packed', statement: 'own' }))).toBe(true);
    expect(claimsNothing(await attested({ fmt: 'packed', statement: 'x5c' }))).toBe(false);
    for (const fmt of ['fido-u2f', 'apple', 'tpm', 'android-key', 'android-safetynet', 'x'])
      expect(claimsNothing(await attested({ fmt })), fmt).toBe(false);
  });

  it('that a passkey signed itself is taken, and only with a good signature', async () => {
    const challenge = newChallenge();
    const made = await Authenticator.create();
    const library = passkeyLibrary(config);
    const own = { challenge, fmt: 'packed', statement: 'own' } as const;
    const response = await made.register(own);
    expect(await library.verifyRegistration({ response, challenge })).toMatchObject({
      credentialId: made.id,
    });
    const other = await made.register({ ...own, signFor: 'AAAA' });
    expect(await library.verifyRegistration({ response: other, challenge })).toBeNull();
  });
});

describe('the library', () => {
  it('is never reached for a ceremony that is not one', async () => {
    const reached = vi.fn(() => Promise.resolve(null));
    const passkeys = {
      ...passkeyLibrary(config),
      verifyAuthentication: reached,
      verifyRegistration: reached,
    };
    given({ passkeys });
    const challenge = newChallenge();
    await send('signin', await phone.signIn({ challenge }), {});
    const device = await makeDevice({ account, authAt: TEST_EPOCH - 600_001 });
    await add(device, phone);
    expect(reached).not.toHaveBeenCalled();
  });

  it('checks nothing without the name of the relying party', async () => {
    const nameless = passkeyLibrary({ ...config, rpId: '' });
    expect(await nameless.verifyRegistration(registration7)).toBeNull();
  });
});

describe('the budget', () => {
  it('of every passkey request holds', async () => {
    const device = await makeDevice({ account, authAt: TEST_EPOCH });
    await makeDevice({ account, endpoint: 'https://push.example.com/1' });
    await signIn();
    const purposes = [
      ['signin', undefined],
      ['fresh', device.cookie],
      ['add', device.cookie],
    ] as const;
    for (const [purpose, cookie] of purposes)
      await expectBudget(`POST ${OPTIONS}#${purpose}`, given, () =>
        post(OPTIONS, { purpose }, cookie),
      );
    const made = await Authenticator.create();
    await expectBudget(`POST ${VERIFY}#signin`, given, () => signIn());
    await expectBudget(`POST ${VERIFY}#add`, given, () => add(device, made));
    await expectBudget(`POST ${VERIFY}#fresh`, given, () => signIn(device, {}, 'fresh', account));
  });
});
