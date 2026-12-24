import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sealChallenge, type Challenge } from '../../src/auth/challenge-cookie';
import { overrideDeps, type Deps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { ROUTES } from '../../src/routes';
import { toB64url } from '../../src/ports/b64';
import { Authenticator, storePasskey, type AnswerOptions } from '../helpers/authenticator';
import { memoryLogger } from '../helpers/fakes';
import { RFC } from '../helpers/push';
import { call } from '../helpers/request';
import { beforeBatch, emptyLedger, withDb } from '../helpers/signin';
import { fakePasswords, fakePwned, makeLink, makeToken, withTokens } from '../helpers/tokens';
import {
  makeAccount,
  makeCode,
  makeDevice,
  makeGrant,
  makeGroup,
  makeInvite,
  makeSeat,
  type Invite,
} from '../helpers/world';

const DAY = 86_400_000;
const TODAY = '2026-10-15';
const config = parseConfig(env);
const rng = seededRng(26);
/** How many of everything an old account has, and an old guest's phone. */
const MANY = 500;
const NUMBERS = JSON.stringify(Array.from({ length: MANY }, (_, i) => i + 1));

const run = (sql: string, ...values: (string | number | null)[]): Promise<unknown> =>
  env.LEDGER.prepare(sql)
    .bind(...values)
    .run();

type Device = { id: string; cookie: string };
/** Ana with a phone that signed in a while ago and one that did just now, and a guest's phone. */
type World = {
  ana: string;
  phone: Device;
  fresh: Device;
  guest: Device;
  /** A guest whose every place has ended. */
  nowhere: Device;
  invites: Record<'good' | 'used' | 'bound', Invite>;
  /** A group that is not Ana's, and one that is. */
  foreign: string;
  own: string;
};

const key = await Authenticator.create();
const others = await Authenticator.create();
const closed = await Authenticator.create();
const unknown = await Authenticator.create();
const CODE = '01AB23CD45EF67GH';
const USED = '99ZZ88YY77XX66WW';

/** Makes the world, young or with a long life behind it. */
async function build(isOld: boolean): Promise<World> {
  await emptyLedger();
  const [ana, bo, off] = [
    await makeAccount({ name: 'Ana' }),
    await makeAccount({ name: 'Bo' }),
    await makeAccount({ name: 'Off', status: 'deactivated' }),
  ];
  for (const [account, login] of [
    [ana, 'ana'],
    [bo, 'bo'],
    [off, 'off'],
  ] as const)
    await makeLink(account, login);
  await storePasskey(ana, key, 5);
  await storePasskey(bo, others);
  await storePasskey(off, closed);
  await makeCode(ana, CODE);
  await makeCode(ana, USED, TEST_EPOCH - 1);
  const [own, foreign] = [await makeGroup(), await makeGroup()];
  await makeSeat(own, { account: ana, name: 'Ana' });
  const free = await makeSeat(own, { name: 'Free' });
  const [phone, fresh] = [
    await makeDevice({ account: ana, authAt: TEST_EPOCH - DAY }),
    await makeDevice({ account: ana, authAt: TEST_EPOCH }),
  ];
  const [guest, nowhere] = [await makeDevice(), await makeDevice()];
  await makeGrant(guest.id, own, free);
  await makeGrant(nowhere.id, own, free, { linkEpoch: 0 });
  const invites = {
    good: await makeInvite(ana),
    used: await makeInvite(ana, { usedAt: TEST_EPOCH - 1 }),
    bound: await makeInvite(ana, { group: own, seat: free }),
  };
  const world = { ana, phone, fresh, guest, nowhere, invites, foreign, own };
  if (!isOld) return world;

  await run('UPDATE accounts SET event_seq = ?2, rev = ?2 WHERE id = ?1', ana, MANY);
  for (const sql of [
    `INSERT INTO account_events (account_id, seq, kind, created_at)
    SELECT ?1, value, 'device.signin', 1 FROM json_each(?2)`,
    `INSERT INTO devices (id, secret_hash, kind, account_id, session_epoch, created_at, last_seen_at, expires_at,
      revoked_at, push_endpoint, push_p256dh, push_auth)
    SELECT 'old-' || value, x'00', 'account', ?1, 1, value, 1, 9000000000000, CASE value % 2 WHEN 0 THEN 5 END,
      'https://web.push.apple.com/' || value, 'k', 'a' FROM json_each(?2)`,
    `INSERT INTO passkeys (credential_id, account_id, public_key, alg, created_at)
    SELECT 'k' || value, ?1, x'00', -8, 1 FROM json_each(?2)`,
    `INSERT INTO recovery_codes (code_hash, account_id, created_at, used_at)
    SELECT CAST('c' || value AS BLOB), ?1, 1, 2 FROM json_each(?2)`,
    `INSERT INTO invites (id, secret_hash, created_by, created_at, expires_at)
    SELECT 'i' || value, x'00', ?1, 1, 2 FROM json_each(?2)`,
    `INSERT INTO jobs (id, kind, ref_id, due_at, created_at)
    SELECT 'alert:' || ?1 || ':' || value, 'alert', ?1, 1, 1 FROM json_each(?2)`,
    `INSERT INTO counters (bucket, window_start, n, expires_at)
    SELECT 'signin:' || ?1, value, 1, 1 FROM json_each(?2)`,
    `INSERT INTO groups (id, kind, name, created_at, last_activity_at)
    SELECT 'g' || value, 'group', ?1, 1, 1 FROM json_each(?2)`,
    `INSERT INTO seats (group_id, id, name, account_id, last_seq, created_seq, created_op_id, created_at)
    SELECT 'g' || value, 's', 'x', ?1, 1, 1, 'x', 1 FROM json_each(?2)`,
    `INSERT INTO seats (group_id, id, name, last_seq, created_seq, created_op_id, created_at)
    SELECT 'g' || value, 'free', ?1, 1, 1, 'x', 1 FROM json_each(?2)`,
  ])
    await run(sql, ana, NUMBERS);
  for (const { id } of [guest, nowhere])
    await run(
      `INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, created_at)
      SELECT ?1, 'g' || value, 'free', 0, 1 FROM json_each(?2)`,
      id,
      NUMBERS,
    );
  return world;
}

type Purpose = Challenge['p'];
type Answer = (o: AnswerOptions) => Promise<Record<string, unknown>>;

/** What a case does: it may change parts of the server or the ledger first, and sends one request. */
type Ask = (w: World, given: (parts: Partial<Deps>) => void) => Promise<Response>;

const post = (path: string, body: unknown, cookie: string): Promise<Response> =>
  call(path, { method: 'POST', body, cookie });
const put = (cookie: string, endpoint: string, p256dh = RFC.p256dh): Promise<Response> =>
  call('/api/push/subscription', {
    method: 'PUT',
    cookie,
    body: { endpoint, keys: { p256dh, auth: RFC.auth } },
  });
const APPLE = 'https://web.push.apple.com/QOne';

/** Uses up a limit of the day. */
const full = (bucket: string, n: number): Promise<unknown> =>
  run(
    `INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (bucket, window_start) DO UPDATE SET n = excluded.n`,
    bucket,
    TEST_EPOCH,
    n,
    TEST_EPOCH + DAY,
  );

const tokenFor = (sub: string): Promise<string> => makeToken({ sub });
const signIn = async (cookie: string, sub: string): Promise<Response> =>
  post('/api/auth/signin', { idToken: await tokenFor(sub), locale: 'en' }, cookie);
const prove = async (route: 'fresh' | 'password-changed', by: Device, sub: string) =>
  post(`/api/auth/${route}`, { idToken: await tokenFor(sub) }, by.cookie);
const signUp = async (by: Device, invite: Invite, sub = 'new'): Promise<Response> =>
  post(
    '/api/auth/signup',
    { invite, idToken: await tokenFor(sub), displayName: 'Cy', locale: 'en' },
    by.cookie,
  );
const options = (by: Device, body: object): Promise<Response> =>
  post('/api/auth/passkey/options', body, by.cookie);

/** Answers a ceremony, which a case can change in every part. */
async function verify(
  by: Device,
  p: Purpose,
  about: Partial<Challenge>,
  answer: Answer,
  { more = {}, times = 1 }: { more?: object; times?: number } = {},
): Promise<Response> {
  const c = toB64url(rng.fill(new Uint8Array(32)));
  const line = await sealChallenge(
    config,
    { c, p, d: by.id, a: null, i: null, ...about },
    TEST_EPOCH,
  );
  const cookie = `pk_s=${by.cookie}; pk_c=${line.slice(5).split(';')[0] ?? ''}`;
  const body = { purpose: p, response: await answer({ challenge: c }), locale: 'en', ...more };
  let response = new Response();
  for (let i = 0; i < times; i += 1)
    response = await call('/api/auth/passkey/verify', {
      method: 'POST',
      body,
      headers: { cookie },
    });
  return response;
}
const by =
  (passkey: Authenticator, o: Partial<AnswerOptions> = {}): Answer =>
  (asked) =>
    passkey.signIn({ count: 9, ...asked, ...o });

/**
 * A refusal: the route, why, the request, its status and code, the rows it reads and the rows it writes.
 * Where an old account costs more than a young one, both figures are there.
 */
type Case = [
  route: string,
  why: string,
  ask: Ask,
  said: string,
  read: number | [young: number, old: number],
  written: number,
];

const WRONG = 'A'.repeat(43);
const PUSH = 'PUT /api/push/subscription';
const CHECK = 'POST /api/invites/check';
const OPTIONS = 'POST /api/auth/passkey/options';
const VERIFY = 'POST /api/auth/passkey/verify';
const SIGNIN = 'POST /api/auth/signin';
const FRESH = 'POST /api/auth/fresh';
const CHANGED = 'POST /api/auth/password-changed';
const SIGNUP = 'POST /api/auth/signup';
const RECOVERY = 'POST /api/auth/recovery';
const PWNED = 'POST /api/auth/pwned-range';
const RESET = 'POST /api/auth/reset';
const LOAD = 'GET /api/groups/:group/bootstrap';
const OLDER = 'GET /api/groups/:group/history';

const check = (by: Device, invite: Invite): Promise<Response> =>
  post('/api/invites/check', invite, by.cookie);
const recover = (by: Device, code: string): Promise<Response> =>
  post('/api/auth/recovery', { code, locale: 'en' }, by.cookie);
const pwned = (by: Device): Promise<Response> =>
  post('/api/auth/pwned-range', { prefix: 'ABCDE' }, by.cookie);
const load = (by: Device, g: string): Promise<Response> =>
  call(`/api/groups/${g}/bootstrap`, { cookie: by.cookie });
const older = (by: Device, g: string): Promise<Response> =>
  call(`/api/groups/${g}/history?before=9`, { cookie: by.cookie });
/** The passkey sign-in of a phone that is signed in, or the proof of the same person again. */
const again = (p: 'signin' | 'fresh', times = 1, w: World, key: Answer): Promise<Response> =>
  verify(w.phone, p, p === 'fresh' ? { a: w.ana } : {}, key, { times });
const adding = (w: World, by = w.fresh, answer: Answer = (o) => unknown.register(o), times = 1) =>
  verify(by, 'add', { a: w.ana }, answer, { times });
const making = (
  w: World,
  by: Device,
  invite: Invite,
  answer: Answer = (o) => unknown.register(o),
) =>
  verify(by, 'signup', { a: 'new', i: invite.id }, answer, {
    more: { invite, displayName: 'Cy' },
  });
/** Has the rows of a phone's day used up. */
const spent = (by: Device): Promise<unknown> =>
  run('UPDATE devices SET rows_day = ?2, rows_n = 100000 WHERE id = ?1', by.id, TODAY);

const CASES: Case[] = [
  [
    PUSH,
    'an address of nobody',
    (w) => put(w.phone.cookie, 'https://example.com/x'),
    '400 invalid',
    2,
    0,
  ],
  [PUSH, 'a key that is none', (w) => put(w.phone.cookie, APPLE, WRONG), '400 invalid', 2, 0],
  [
    PUSH,
    'too many today',
    async (w) => (await full(`push_sub:${w.phone.id}`, 20), put(w.phone.cookie, APPLE)),
    '429 rate_limited',
    4,
    0,
  ],
  // Three rows for each place that ended, of which a phone has few, and 20 times a day at most.
  [
    PUSH,
    'a guest without a place',
    (w) => put(w.nowhere.cookie, APPLE),
    '401 signed_out',
    [9, 1509],
    2,
  ],
  [
    PUSH,
    'signed out meanwhile',
    (w, given) => {
      const out = (): Promise<unknown> =>
        run('UPDATE devices SET revoked_at = 5 WHERE id = ?1', w.phone.id);
      given(withDb(beforeBatch(HOT_STATEMENTS.storePush, out)));
      return put(w.phone.cookie, APPLE);
    },
    '401 device_revoked',
    8,
    2,
  ],

  [
    CHECK,
    'an invite of nobody',
    (w) => check(w.phone, { id: 'x'.repeat(22), secret: WRONG }),
    '404 invite_invalid',
    3,
    2,
  ],
  [
    CHECK,
    'a wrong secret',
    (w) => check(w.phone, { ...w.invites.good, secret: WRONG }),
    '404 invite_invalid',
    5,
    2,
  ],
  [
    CHECK,
    'a wrong link of the owner',
    (w) => check(w.phone, { id: 'owner', secret: WRONG }),
    '404 invite_invalid',
    9,
    2,
  ],
  [
    CHECK,
    'too many wrong ones',
    async (w) => {
      await full(`invite_fail:${w.phone.id}`, 10);
      return check(w.phone, { ...w.invites.good, secret: WRONG });
    },
    '429 rate_limited',
    6,
    0,
  ],

  [OPTIONS, 'fresh: a guest', (w) => options(w.guest, { purpose: 'fresh' }), '403 forbidden', 1, 0],
  [OPTIONS, 'add: a guest', (w) => options(w.guest, { purpose: 'add' }), '403 forbidden', 1, 0],
  [
    OPTIONS,
    'add: signed in long ago',
    (w) => options(w.phone, { purpose: 'add' }),
    '403 fresh_signin_required',
    2,
    0,
  ],
  [
    OPTIONS,
    'signup: signed in',
    (w) => options(w.phone, { purpose: 'signup', invite: w.invites.good }),
    '409 already_signed_in',
    4,
    0,
  ],
  [
    OPTIONS,
    'signup: a used invite',
    (w) => options(w.guest, { purpose: 'signup', invite: w.invites.used }),
    '404 invite_invalid',
    3,
    0,
  ],
  [
    OPTIONS,
    'signup: an invite for a name',
    (w) => options(w.guest, { purpose: 'signup', invite: w.invites.bound }),
    '422 rejected',
    5,
    0,
  ],
  [
    OPTIONS,
    'signup: a wrong secret',
    (w) => options(w.guest, { purpose: 'signup', invite: { ...w.invites.good, secret: WRONG } }),
    '404 invite_invalid',
    4,
    2,
  ],

  [
    VERIFY,
    'no ceremony',
    (w) => post('/api/auth/passkey/verify', {}, w.phone.cookie),
    '400 invalid',
    2,
    0,
  ],
  [
    VERIFY,
    'a ceremony of another phone',
    (w) => verify(w.phone, 'signin', { d: 'x' }, by(key)),
    '401 challenge_invalid',
    2,
    0,
  ],
  [
    VERIFY,
    'signin: a passkey nobody has',
    (w) => again('signin', 1, w, by(unknown)),
    '401 passkey_invalid',
    2,
    0,
  ],
  [
    VERIFY,
    'signin: a bad signature',
    (w) => again('signin', 1, w, by(key, { rpId: 'x' })),
    '401 passkey_invalid',
    4,
    0,
  ],
  [
    VERIFY,
    'signin: a count that went back',
    (w) => again('signin', 1, w, by(key, { count: 1 })),
    '401 passkey_invalid',
    17,
    10,
  ],
  [
    VERIFY,
    'signin: a count that went back, again',
    async (w) => {
      await again('signin', 1, w, by(key, { count: 1 }));
      return again('signin', 1, w, by(key, { count: 1 }));
    },
    '401 passkey_invalid',
    17,
    6,
  ],
  [
    VERIFY,
    'signin: of somebody else',
    (w) => again('signin', 1, w, by(others)),
    '409 already_signed_in',
    4,
    0,
  ],
  [
    VERIFY,
    'signin: of a closed account',
    (w) => again('signin', 1, w, by(closed)),
    '403 account_deactivated',
    4,
    0,
  ],
  [
    VERIFY,
    'signin: too many today',
    async (w) => (await full(`passkey:${w.ana}`, 20), again('signin', 1, w, by(key))),
    '429 rate_limited',
    6,
    0,
  ],
  [
    VERIFY,
    'fresh: of somebody else',
    (w) => again('fresh', 1, w, by(others)),
    '403 forbidden',
    4,
    0,
  ],
  [VERIFY, 'add: signed in long ago', (w) => adding(w, w.phone), '403 fresh_signin_required', 2, 0],
  [
    VERIFY,
    'add: a bad answer',
    (w) => adding(w, w.fresh, (o) => unknown.register({ ...o, rpId: 'x' })),
    '401 passkey_invalid',
    2,
    0,
  ],
  [
    VERIFY,
    'add: a passkey that is there',
    (w) => adding(w, w.fresh, (o) => key.register(o)),
    '401 challenge_invalid',
    6,
    0,
  ],
  [
    VERIFY,
    'add: an answer sent again',
    (w) => adding(w, w.fresh, undefined, 2),
    '401 challenge_invalid',
    6,
    0,
  ],
  [
    VERIFY,
    'signup: signed in',
    (w) => making(w, w.phone, w.invites.good),
    '409 already_signed_in',
    4,
    0,
  ],
  [
    VERIFY,
    'signup: a used invite',
    (w) => making(w, w.guest, w.invites.used),
    '404 invite_invalid',
    3,
    0,
  ],
  [
    VERIFY,
    'signup: a bad answer',
    (w) => making(w, w.guest, w.invites.good, (o) => unknown.register({ ...o, rpId: 'x' })),
    '401 passkey_invalid',
    1,
    0,
  ],

  [
    SIGNIN,
    'no token',
    (w) => post('/api/auth/signin', { idToken: 'x.y.z', locale: 'en' }, w.phone.cookie),
    '401 token_invalid',
    2,
    0,
  ],
  [
    SIGNIN,
    'a login without an account',
    (w) => signIn(w.phone.cookie, 'new'),
    '403 no_account',
    3,
    2,
  ],
  [
    SIGNIN,
    'a closed account',
    (w) => signIn(w.guest.cookie, 'off'),
    '403 account_deactivated',
    4,
    2,
  ],
  [
    SIGNIN,
    'somebody else is signed in',
    (w) => signIn(w.phone.cookie, 'bo'),
    '409 already_signed_in',
    5,
    2,
  ],
  [
    SIGNIN,
    'too many today',
    async (w) => (await full('signin:ana', 20), signIn(w.phone.cookie, 'ana')),
    '429 rate_limited',
    4,
    0,
  ],
  [
    SIGNIN,
    'a token that Google refuses',
    (w, given) => (given({ passwords: fakePasswords('refused') }), signIn(w.phone.cookie, 'ana')),
    '401 token_invalid',
    5,
    2,
  ],

  [FRESH, 'a guest', (w) => prove('fresh', w.guest, 'ana'), '403 forbidden', 1, 0],
  [
    FRESH,
    'the login of somebody else',
    (w) => prove('fresh', w.phone, 'bo'),
    '403 forbidden',
    5,
    2,
  ],
  [
    FRESH,
    'a login without an account',
    (w) => prove('fresh', w.phone, 'new'),
    '403 forbidden',
    3,
    2,
  ],
  [
    FRESH,
    'too many today',
    async (w) => (await full(`fresh:${w.phone.id}`, 30), prove('fresh', w.phone, 'ana')),
    '429 rate_limited',
    4,
    0,
  ],
  [
    CHANGED,
    'signed in long ago',
    (w) => prove('password-changed', w.phone, 'ana'),
    '403 fresh_signin_required',
    2,
    0,
  ],
  [
    CHANGED,
    'the login of somebody else',
    (w) => prove('password-changed', w.fresh, 'bo'),
    '403 forbidden',
    5,
    2,
  ],
  [
    CHANGED,
    'no answer from Google',
    (w, given) => {
      given({ passwords: fakePasswords('unavailable') });
      return prove('password-changed', w.fresh, 'ana');
    },
    '503 upstream_unavailable',
    5,
    2,
  ],

  [SIGNUP, 'signed in', (w) => signUp(w.phone, w.invites.good), '409 already_signed_in', 4, 0],
  [
    SIGNUP,
    'a login that has an account',
    (w) => signUp(w.guest, w.invites.good, 'ana'),
    '409 conflict',
    3,
    0,
  ],
  [SIGNUP, 'a used invite', (w) => signUp(w.guest, w.invites.used), '404 invite_invalid', 3, 0],
  [SIGNUP, 'an invite for a name', (w) => signUp(w.guest, w.invites.bound), '422 rejected', 5, 0],
  [
    SIGNUP,
    'a wrong secret',
    (w) => signUp(w.guest, { ...w.invites.good, secret: WRONG }),
    '404 invite_invalid',
    4,
    2,
  ],

  [RECOVERY, 'no code', (w) => recover(w.phone, 'nothing'), '401 code_invalid', 2, 0],
  [RECOVERY, 'a code of nobody', (w) => recover(w.phone, 'A'.repeat(16)), '401 code_invalid', 3, 2],
  [RECOVERY, 'a used code', (w) => recover(w.phone, USED), '401 code_invalid', 5, 2],
  [
    RECOVERY,
    'too many wrong ones',
    async (w) => (await full(`recovery_fail:${w.phone.id}`, 10), recover(w.phone, USED)),
    '429 rate_limited',
    6,
    0,
  ],

  [
    PWNED,
    'too many today',
    async (w) => (await full(`pwned:${w.phone.id}`, 10), pwned(w.phone)),
    '429 rate_limited',
    4,
    0,
  ],
  [
    PWNED,
    'too many of everybody',
    async (w) => (await full('pwned:*', 300), pwned(w.phone)),
    '429 rate_limited',
    5,
    2,
  ],
  [
    RESET,
    'too many of everybody',
    async (w) => {
      await full('reset:*', config.capResetDay);
      return post('/api/auth/reset', { email: 'ana@example.com', locale: 'en' }, w.phone.cookie);
    },
    '429 reset_busy',
    5,
    2,
  ],

  [LOAD, 'a group of others', (w) => load(w.phone, w.foreign), '404 not_found', 4, 0],
  [LOAD, 'a guest whose place ended', (w) => load(w.nowhere, w.own), '404 not_found', 4, 0],
  [
    LOAD,
    'no rows left',
    async (w) => (await spent(w.phone), load(w.phone, w.own)),
    '429 daily_cap',
    [5, 6],
    0,
  ],
  [
    LOAD,
    'too many today',
    async (w) => (await full(`bootstrap:${w.own}:${w.phone.id}`, 3), load(w.phone, w.own)),
    '429 daily_cap',
    [7, 8],
    0,
  ],
  [OLDER, 'a group of others', (w) => older(w.phone, w.foreign), '404 not_found', 4, 0],
  [
    OLDER,
    'no rows left',
    async (w) => (await spent(w.phone), older(w.phone, w.own)),
    '429 daily_cap',
    [5, 6],
    0,
  ],
  [
    OLDER,
    'too many today',
    async (w) => (await full(`history:${w.phone.id}`, 300), older(w.phone, w.own)),
    '429 daily_cap',
    [7, 8],
    0,
  ],
];

let log = memoryLogger();

/** Puts in the parts of the server for a case. */
function given(parts: Partial<Deps> = {}): void {
  log = memoryLogger();
  withTokens({
    env: config,
    log,
    clock: testClock(TEST_EPOCH),
    passwords: fakePasswords(TEST_EPOCH - DAY),
    pwned: fakePwned(''),
    ...parts,
  });
}

beforeAll(async () => {
  given();
  // The first request of an isolate also checks the environment.
  await call('/api/health');
});
afterAll(() => overrideDeps(null));

describe('a refused request with a session', () => {
  it.each(CASES)('to %s, %s', async (route, _why, ask, said, read, written) => {
    const seen: unknown[] = [];
    for (const isOld of [false, true]) {
      const world = await build(isOld);
      given();
      const response = await ask(world, given);
      const { code } = (await response.json()) as { code?: string };
      const line = log.requests.at(-1);
      expect(`${line?.method} ${line?.route}`).toBe(route);
      seen.push([`${response.status} ${code}`, line?.rr, line?.rw]);
    }
    const [young, old] = typeof read === 'number' ? [read, read] : read;
    expect(seen).toEqual([
      [said, young, written],
      [said, old, written],
    ]);
  });

  it('is held for every route that takes one', () => {
    const held = new Set(CASES.map(([route]) => route));
    const names = ROUTES.map(({ method, path }) => `${method} ${path}`);
    // The first three have tests of their own, the others refuse nobody who has a session.
    const elsewhere = ['POST /api/sync', 'POST /api/join', 'POST /api/join/peek'];
    const never = ['GET /api/health', 'POST /api/auth/signout', 'DELETE /api/push/subscription'];
    expect([...held, ...elsewhere, ...never].sort()).toEqual(names.sort());
  });
});
