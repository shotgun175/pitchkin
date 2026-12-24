import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { seededRng, TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newSecret } from '../../src/auth/mint';
import { CountingDb } from '../../src/db/counting';
import { DbError } from '../../src/db/errors';
import { overrideDeps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { reply } from '../../src/mw/problem';
import type { Db } from '../../src/ports/db';
import { defineRoute, type AuthLevel, type Ctx, type RouteDef } from '../../src/route';
import { ROUTES } from '../../src/routes';
import { dumpAll, ledger } from '../helpers/db';
import { memoryLogger } from '../helpers/fakes';
import { callRoutes, problemOf } from '../helpers/request';
import { makeAccount, makeDevice, makeGroup, type DeviceOptions } from '../helpers/world';

const MINUTE = 60_000;
const DAY = 86_400_000;
const CLEARED = 'pk_s=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict';

/** What the last handler saw. */
let last: Ctx['session'] | undefined;

/** A route of an auth level. */
function level(auth: AuthLevel, method: 'GET' | 'POST' = 'GET'): RouteDef {
  return defineRoute({
    method,
    path: `/api/probe/${auth}`,
    auth,
    body: null,
    limits: [],
    schema: null,
    handler: (ctx) => {
      last = ctx.session;
      return Promise.resolve(reply(ctx, { ok: true }));
    },
  });
}
const LEVELS: readonly RouteDef[] = [
  ...(['none', 'device', 'account', 'fresh'] as const).map((auth) => level(auth)),
  level('owner'),
  level('owner', 'POST'),
];

let log = memoryLogger();
let clock: TestClock;
beforeEach(() => {
  log = memoryLogger();
  clock = testClock(TEST_EPOCH);
  last = undefined;
  overrideDeps({ log, clock });
});
afterEach(() => overrideDeps(null));

/** Sends to a level. */
const send = (auth: AuthLevel, cookie?: string, method = 'GET'): Promise<Response> =>
  callRoutes(LEVELS, `/api/probe/${auth}`, { cookie, method });

/** The status and code of a level's answer. */
const outcome = async (auth: AuthLevel, cookie?: string, method = 'GET'): Promise<unknown[]> =>
  problemOf(await send(auth, cookie, method));

/** The last character of a cookie changed. */
const spoiled = (cookie: string): string =>
  cookie.slice(0, -1) + (cookie.endsWith('A') ? 'B' : 'A');

describe('a session', () => {
  it('of a guest and of an account reaches the handler, without its secret in the log', async () => {
    const guest = await makeDevice({
      opsDay: '2026-10-15',
      opsN: 4,
      opsBytes: 900,
      rowsDay: '2026-10-14',
      rowsN: 9,
    });
    expect(await outcome('device', guest.cookie)).toEqual([200, null]);
    expect(last).toEqual({
      deviceId: guest.id,
      kind: 'guest',
      accountId: null,
      role: null,
      epoch: null,
      authAt: null,
      label: 'Safari on iPhone',
      locale: 'en',
      lastSeenAt: TEST_EPOCH,
      accountRev: null,
      eventSeq: null,
      subscriptionEndpoint: null,
      opsToday: 4,
      bytesToday: 900,
      // Yesterday's rows are not today's.
      rowsToday: 0,
      cookieValue: guest.cookie,
    });
    const account = await makeAccount({ role: 'owner', epoch: 3 });
    const device = await makeDevice({
      account,
      epoch: 3,
      authAt: TEST_EPOCH - 1,
      opsDay: '2026-10-14',
      opsN: 4,
      opsBytes: 900,
      endpoint: 'https://push.example/x',
      rowsDay: '2026-10-15',
      rowsN: 9,
    });
    expect(await outcome('device', device.cookie)).toEqual([200, null]);
    expect(last).toMatchObject({
      kind: 'account',
      accountId: account,
      role: 'owner',
      epoch: 3,
      authAt: TEST_EPOCH - 1,
      accountRev: 1,
      eventSeq: 0,
      subscriptionEndpoint: 'https://push.example/x',
      opsToday: 0,
      bytesToday: 0,
      rowsToday: 9,
    });
    expect(log.requests.map(({ kind }) => kind)).toEqual(['guest', 'account']);
    expect(log.requests[0]?.dev).toMatch(/^[0-9a-f]{8}$/);
    expect(log.requests[0]?.dev).not.toBe(log.requests[1]?.dev);
    const text = JSON.stringify(log);
    for (const secret of [guest.id, device.id, account, ...guest.cookie.split('.')])
      expect(text).not.toContain(secret);
  });

  /** Everything that makes a session signed out, each on its own. */
  const DEAD: [string, () => Promise<string | undefined>][] = [
    ['a malformed cookie', () => Promise.resolve('nonsense')],
    [
      'a session that expires now',
      async () => (await makeDevice({ expiresAt: TEST_EPOCH })).cookie,
    ],
    [
      'an old epoch',
      async () => (await makeDevice({ account: await makeAccount({ epoch: 2 }) })).cookie,
    ],
    [
      'a newer epoch',
      async () => (await makeDevice({ account: await makeAccount(), epoch: 2 })).cookie,
    ],
    ...['deactivated', 'merged', 'deleting'].map((status): (typeof DEAD)[number] => [
      `a ${status} account`,
      async () => (await makeDevice({ account: await makeAccount({ status }) })).cookie,
    ]),
  ];

  /** No cookie, and those this Worker does not know. A sign-in may have replaced one while its request was under way. */
  const UNKNOWN: typeof DEAD = [
    ['no cookie', () => Promise.resolve(undefined)],
    ['an unknown id', async () => `AAAAAAAAAAAAAAAAAAAAAA${(await makeDevice()).cookie.slice(22)}`],
    ['a wrong secret', async () => spoiled((await makeDevice()).cookie)],
  ];

  it.each([
    ...DEAD.map(([name, make]) => [name, 'cleared', make, [CLEARED]] as const),
    ...UNKNOWN.map(([name, make]) => [name, 'left alone', make, []] as const),
  ])('with %s is signed out, and its cookie %s', async (_name, _what, make, cookies) => {
    const cookie = await make();
    for (const auth of ['device', 'account', 'fresh', 'owner'] as const) {
      const response = await send(auth, cookie);
      expect(response.headers.getSetCookie(), auth).toEqual(cookies);
      expect(response.headers.get('clear-site-data')).toBeNull();
      expect(await problemOf(response), auth).toEqual([401, 'signed_out']);
    }
    expect(last).toBeUndefined();
  });

  it.each([...DEAD, ...UNKNOWN])(
    'with %s is no session on a route that needs none',
    async (_name, make) => {
      const response = await send('none', await make());
      expect([response.status, response.headers.getSetCookie()]).toEqual([200, []]);
      expect(last).toBeNull();
    },
  );

  it('is signed out beside a cookie of another name, which is left alone too', async () => {
    const headers = { cookie: 'other=1; pk_c=2' };
    const response = await callRoutes(LEVELS, '/api/probe/device', { headers });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(response)).toEqual([401, 'signed_out']);
  });

  it('that a sign-in just replaced does not take the new cookie away', async () => {
    const { id, cookie } = await makeDevice();
    const { secret, hash } = await newSecret(seededRng(9));
    await env.LEDGER.prepare('UPDATE devices SET secret_hash = ?2 WHERE id = ?1')
      .bind(id, hash)
      .run();
    const late = await send('device', cookie);
    expect([late.status, late.headers.get('set-cookie')]).toEqual([401, null]);
    expect((await send('device', `${id}.${secret}`)).status).toBe(200);
  });

  it('is not even looked for in the database of another environment', async () => {
    const wrong = { ...parseConfig(env), firebaseProjectId: 'other' };
    overrideDeps({ log, clock, env: wrong });
    for (const cookie of ['nonsense', (await makeDevice({ expiresAt: 1 })).cookie]) {
      const response = await send('device', cookie);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await problemOf(response)).toEqual([503, 'misconfigured']);
    }
  });

  it('without its account is signed out', async () => {
    const { id, cookie } = await makeDevice();
    await env.LEDGER.prepare("UPDATE devices SET kind = 'account' WHERE id = ?1").bind(id).run();
    expect(await outcome('device', cookie)).toEqual([401, 'signed_out']);
  });

  it('expires a millisecond after it was still good', async () => {
    const { cookie } = await makeDevice({ expiresAt: TEST_EPOCH + 1 });
    expect(await outcome('device', cookie)).toEqual([200, null]);
    clock.advance(1);
    expect(await outcome('device', cookie)).toEqual([401, 'signed_out']);
  });

  it('that was revoked wipes the phone, only for whoever holds its secret', async () => {
    // Revoked comes before every other reason, so a phone away for months is wiped too.
    const account = await makeAccount({ status: 'deactivated', epoch: 9 });
    const { cookie } = await makeDevice({ account, revokedAt: 5, expiresAt: 6 });
    const response = await send('device', cookie);
    expect(response.headers.get('clear-site-data')).toBe('"cookies", "storage"');
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    expect(await problemOf(response)).toEqual([401, 'device_revoked']);
    const wrong = await send('device', spoiled(cookie));
    expect(wrong.headers.get('clear-site-data')).toBeNull();
    expect(wrong.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(wrong)).toEqual([401, 'signed_out']);
    const open = await send('none', cookie);
    expect([open.status, open.headers.get('clear-site-data')]).toEqual([200, null]);
    expect(open.headers.getSetCookie()).toEqual([]);
  });

  it('uses the cookie of its environment', async () => {
    const { cookie } = await makeDevice();
    await env.LEDGER.prepare("UPDATE meta SET value = 'prod' WHERE key = 'environment'").run();
    const prod = {
      ...parseConfig(env),
      environment: 'prod',
      firebaseApiKey: 'key',
    };
    overrideDeps({ log, clock, env: prod });
    try {
      const other = await send('device', cookie);
      expect([other.status, other.headers.getSetCookie()]).toEqual([401, []]);
      const malformed = { headers: { cookie: '__Host-pk_s=nonsense' } };
      const refused = await callRoutes(LEVELS, '/api/probe/device', malformed);
      expect(refused.headers.getSetCookie()).toEqual([
        '__Host-pk_s=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict',
      ]);
      const headers = { cookie: `__Host-pk_s=${cookie}` };
      expect((await callRoutes(LEVELS, '/api/probe/device', { headers })).status).toBe(200);
    } finally {
      await env.LEDGER.prepare("UPDATE meta SET value = 'dev' WHERE key = 'environment'").run();
    }
  });
});

describe('the levels', () => {
  it('ask for an account, and for a sign-in of the last 10 minutes', async () => {
    const guest = await makeDevice();
    const account = await makeAccount();
    const at = async (authAt: number | null): Promise<string> =>
      (await makeDevice({ account, authAt })).cookie;
    expect(await outcome('account', guest.cookie)).toEqual([403, 'forbidden']);
    expect(await outcome('fresh', guest.cookie)).toEqual([403, 'forbidden']);
    expect(await outcome('account', await at(null))).toEqual([200, null]);
    expect(await outcome('fresh', await at(null))).toEqual([403, 'fresh_signin_required']);
    expect(await outcome('fresh', await at(TEST_EPOCH - 10 * MINUTE))).toEqual([200, null]);
    expect(await outcome('fresh', await at(TEST_EPOCH - 10 * MINUTE - 1))).toEqual([
      403,
      'fresh_signin_required',
    ]);
    // None of these ends the session.
    const response = await send('fresh', await at(null));
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('hide the owner routes from everyone else, and let the owner write after a fresh sign-in', async () => {
    const cookieOf = async (options: DeviceOptions): Promise<string> =>
      (await makeDevice({ authAt: TEST_EPOCH, ...options })).cookie;
    const owner = await makeAccount({ role: 'owner' });
    for (const cookie of [await cookieOf({}), await cookieOf({ account: await makeAccount() })])
      for (const method of ['GET', 'POST'])
        expect(await outcome('owner', cookie, method)).toEqual([404, 'not_found']);
    const fresh = await cookieOf({ account: owner });
    expect(await outcome('owner', fresh)).toEqual([200, null]);
    expect(await outcome('owner', fresh, 'POST')).toEqual([200, null]);
    const stale = await cookieOf({ account: owner, authAt: TEST_EPOCH - 10 * MINUTE - 1 });
    expect(await outcome('owner', stale)).toEqual([200, null]);
    expect((await send('owner', stale, 'HEAD')).status).toBe(200);
    expect(await outcome('owner', stale, 'POST')).toEqual([403, 'fresh_signin_required']);
  });
});

describe('the slide', () => {
  /** The rows of a device's times. */
  const times = async (id: string): Promise<unknown> =>
    env.LEDGER.prepare('SELECT last_seen_at, expires_at FROM devices WHERE id = ?1')
      .bind(id)
      .first();

  it('keeps a device signed in for 90 more days, once a day, with the same cookie', async () => {
    const seen = TEST_EPOCH - DAY - 1;
    const { id, cookie } = await makeDevice({ lastSeenAt: seen, expiresAt: TEST_EPOCH + 5 });
    const response = await send('device', cookie);
    expect(response.headers.getSetCookie()).toEqual([
      `pk_s=${cookie}; Path=/; Max-Age=7776000; HttpOnly; SameSite=Strict`,
    ]);
    expect(await times(id)).toEqual({
      last_seen_at: TEST_EPOCH,
      expires_at: TEST_EPOCH + 90 * DAY,
    });
    expect(log.requests[0]?.rw).toBeGreaterThan(0);
    const again = await send('device', cookie);
    expect([again.headers.getSetCookie(), log.requests[1]?.rw]).toEqual([[], 0]);
  });

  it.each([
    ['23 hours', 23 * 60 * MINUTE],
    ['24 hours', DAY],
  ])('writes nothing for a device seen %s ago', async (_name, ago) => {
    const { cookie } = await makeDevice({ lastSeenAt: TEST_EPOCH - ago });
    const before = await dumpAll();
    const response = await send('device', cookie);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await dumpAll()).toEqual(before);
  });

  it('writes nothing for a refused request, nor while frozen', async () => {
    const { cookie } = await makeDevice({ lastSeenAt: TEST_EPOCH - 2 * DAY });
    const before = await dumpAll();
    expect((await send('account', cookie)).headers.getSetCookie()).toEqual([]);
    overrideDeps({ log, clock, env: { ...parseConfig(env), maintenance: true } });
    const frozen = await callRoutes(ROUTES, '/api/health', { cookie });
    expect([frozen.status, frozen.headers.getSetCookie()]).toEqual([200, []]);
    expect(await dumpAll()).toEqual(before);
  });

  it('never sends the old cookie after a handler has set or cleared one', async () => {
    const { id, cookie } = await makeDevice({ lastSeenAt: TEST_EPOCH - 2 * DAY });
    const route = defineRoute({
      method: 'GET',
      path: '/api/probe/rotates',
      auth: 'device',
      body: null,
      limits: [],
      schema: null,
      handler: (ctx) => {
        ctx.setCookies.push('pk_s=new; Path=/');
        return Promise.resolve(reply(ctx, {}));
      },
    });
    const response = await callRoutes([route], '/api/probe/rotates', { cookie });
    expect(response.headers.getSetCookie()).toEqual(['pk_s=new; Path=/']);
    expect(await times(id)).toMatchObject({ last_seen_at: TEST_EPOCH - 2 * DAY });
  });
});

describe('a slide that comes late', () => {
  const DAYS = 2 * DAY;

  /** Answers a device last seen two days ago, while a change is made to its row. */
  async function during(
    change: (id: string) => Promise<unknown>,
  ): Promise<{ response: Response; row: unknown }> {
    const { id, cookie } = await makeDevice({ lastSeenAt: TEST_EPOCH - DAYS });
    const route = defineRoute({
      method: 'GET',
      path: '/api/probe/slow',
      auth: 'device',
      body: null,
      limits: [],
      schema: null,
      handler: async (ctx) => {
        await change(id);
        return reply(ctx, { ok: true });
      },
    });
    const response = await callRoutes([route], '/api/probe/slow', { cookie });
    const row = await env.LEDGER.prepare(
      'SELECT last_seen_at, expires_at FROM devices WHERE id = ?1',
    )
      .bind(id)
      .first();
    return { response, row };
  }

  it('does not bring back a secret that a sign-in has replaced', async () => {
    const { hash } = await newSecret(seededRng(10));
    const { response, row } = await during((id) =>
      env.LEDGER.prepare(
        'UPDATE devices SET secret_hash = ?2, last_seen_at = 5, expires_at = 6 WHERE id = ?1',
      )
        .bind(id, hash)
        .run(),
    );
    expect([response.status, response.headers.getSetCookie()]).toEqual([200, []]);
    expect(row).toEqual({ last_seen_at: 5, expires_at: 6 });
  });

  it('does not keep a device that was signed out from elsewhere', async () => {
    const { response, row } = await during((id) =>
      env.LEDGER.prepare('UPDATE devices SET revoked_at = 5, expires_at = 6 WHERE id = ?1')
        .bind(id)
        .run(),
    );
    expect([response.status, response.headers.getSetCookie()]).toEqual([200, []]);
    expect(row).toEqual({ last_seen_at: TEST_EPOCH - DAYS, expires_at: 6 });
  });

  it('that fails costs the cookie, not the answer', async () => {
    const inner = ledger();
    const db: Db = {
      ...inner,
      run: (sql, ...params) =>
        sql === HOT_STATEMENTS.slide
          ? Promise.reject(new DbError('other'))
          : inner.run(sql, ...params),
    };
    overrideDeps({ log, clock, db: new CountingDb(db) });
    const { response } = await during(() => Promise.resolve());
    expect([response.status, response.headers.getSetCookie()]).toEqual([200, []]);
    expect(log.errors).toEqual([{ rid: '', name: 'DbError', code: 'db_other' }]);
  });
});

describe('the order', () => {
  it('asks for the session before it looks at the input', async () => {
    const group = await makeGroup();
    const strict = defineRoute({
      method: 'POST',
      path: '/api/probe/groups/:group',
      auth: 'member',
      body: { cap: 100, type: 'json' },
      limits: [],
      schema: () => {
        throw new Error('built for a stranger');
      },
      handler: (ctx) => Promise.resolve(reply(ctx, {})),
    });
    const options = { method: 'POST', body: '{' };
    const path = `/api/probe/groups/${group}`;
    expect(await problemOf(await callRoutes([strict], path, options))).toEqual([401, 'signed_out']);
    const { cookie } = await makeDevice();
    const known = { ...options, cookie };
    expect(await problemOf(await callRoutes([strict], path, known))).toEqual([404, 'not_found']);
  });
});
