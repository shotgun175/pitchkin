import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index';
import { CountingDb } from '../../src/db/counting';
import { DbError } from '../../src/db/errors';
import { overrideDeps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { fail } from '../../src/mw/problem';
import { Usage } from '../../src/mw/usage';
import { anonLimit } from '../../src/ports/rate-limit';
import { defineRoute, type RouteDef } from '../../src/route';
import { ROUTES } from '../../src/routes';
import { ledger } from '../helpers/db';
import { consoleLines, fakeRateLimit, memoryLogger, recordingDb } from '../helpers/fakes';
import { call, callRoutes, ORIGIN, problemOf, requestTo } from '../helpers/request';
import { PROBES, seen, throwing } from '../helpers/routes';

const CONFIG = parseConfig(env);
const FROZEN = { ...CONFIG, maintenance: true };
const JSON_PATH = '/api/probe/json';
const GOOD = { method: 'POST', body: { name: 'Ana' } };

let log = memoryLogger();
beforeEach(() => {
  log = memoryLogger();
  seen.inputs.length = 0;
  seen.params.length = 0;
  overrideDeps({ log, usage: new Usage() });
});
afterEach(() => {
  overrideDeps(null);
  vi.restoreAllMocks();
});

/** A path of a route with every parameter filled in. */
const concrete = (path: string): string => path.replaceAll(/:\w+/g, 'x');

/** Sends to the probes and gives the status, the code and the details. */
const probe = async (path: string, options: Parameters<typeof call>[1] = {}): Promise<unknown[]> =>
  problemOf(await callRoutes(PROBES, path, options));

describe('step 1, the route', () => {
  it.each(['/api/nothing', '/api', '/api/health/', '/api//health', '/other', '/api/HEALTH'])(
    'answers 404 for %s',
    async (path) => {
      expect(await problemOf(await call(path))).toEqual([404, 'not_found']);
      expect(log.requests).toMatchObject([{ route: 'unmatched', status: 404, code: 'not_found' }]);
    },
  );

  it('answers 405 without a code for a wrong method, and names the right ones', async () => {
    const wrong = await call('/api/health', { method: 'POST' });
    expect(wrong.headers.get('allow')).toBe('GET, HEAD');
    expect(await wrong.json()).toEqual({
      type: 'about:blank',
      title: 'Method not allowed',
      status: 405,
    });
    const two = await callRoutes(PROBES, '/api/probe/bytes', { method: 'PATCH' });
    expect([two.status, two.headers.get('allow')]).toEqual([405, 'PUT, DELETE']);
  });

  it('answers 405 to OPTIONS on every route, with no CORS header', async () => {
    for (const { path } of [...ROUTES, ...PROBES]) {
      const headers = {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      };
      const options = { method: 'OPTIONS', headers };
      const response = await callRoutes([...ROUTES, ...PROBES], concrete(path), options);
      expect(response.status, path).toBe(405);
      const names = [...response.headers.keys()];
      expect(names.filter((name) => name.startsWith('access-control'))).toEqual([]);
    }
  });

  it('answers HEAD where it answers GET, without a body', async () => {
    const response = await call('/api/health', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect((await callRoutes(PROBES, JSON_PATH, { method: 'HEAD' })).status).toBe(405);
  });
});

describe('step 2, the host and the freeze', () => {
  it('refuses another host, in the address or in the header', async () => {
    const elsewhere = new Request(
      'http://preview.example.com/api/health',
      requestTo('/api/health', { headers: { host: null } }),
    );
    expect(await problemOf(await callRoutes(ROUTES, '', elsewhere))).toEqual([421, 'misdirected']);
    const header = { headers: { host: 'preview.example.com' } };
    expect(await problemOf(await call('/api/health', header))).toEqual([421, 'misdirected']);
    // The same name at another port is another host.
    const port = { headers: { host: 'localhost:8787' } };
    expect(await problemOf(await call('/api/health', port))).toEqual([421, 'misdirected']);
  });

  it('answers 503 on every route but health while frozen', async () => {
    overrideDeps({ log, env: FROZEN });
    const all = [...ROUTES, ...PROBES];
    for (const { method, path } of all) {
      const response = await callRoutes(all, concrete(path), { method });
      if (path === '/api/health') {
        expect(response.status).toBe(200);
        continue;
      }
      expect(response.headers.get('retry-after'), path).toBe('300');
      expect(await response.json(), path).toMatchObject({
        status: 503,
        code: 'maintenance',
        retry_after: 300,
      });
    }
    expect(seen.inputs).toEqual([]);
  });

  it('answers the host first, then the freeze, then the origin', async () => {
    const evil = { origin: 'https://evil.example' };
    overrideDeps({ log, env: FROZEN });
    const both = { ...GOOD, headers: { ...evil, host: 'evil.example' } };
    expect(await probe(JSON_PATH, both)).toEqual([421, 'misdirected']);
    expect(await probe(JSON_PATH, { ...GOOD, headers: evil })).toEqual([503, 'maintenance']);
    overrideDeps({ log });
    expect(await probe(JSON_PATH, { ...GOOD, headers: evil })).toEqual([403, 'bad_origin']);
  });
});

describe('step 3, the origin and the type', () => {
  it.each<[string, Record<string, string | null>]>([
    ['another origin', { origin: 'https://evil.example' }],
    ['another origin that calls itself the same site', { origin: `${ORIGIN}.evil.example` }],
    ['the origin null', { origin: 'null' }],
    ['the origin with a slash', { origin: `${ORIGIN}/` }],
    ['no origin from another site', { origin: null, 'sec-fetch-site': 'cross-site' }],
    ['no origin from the same site only', { origin: null, 'sec-fetch-site': 'same-site' }],
    ['no origin and no word on the site', { origin: null, 'sec-fetch-site': null }],
  ])('refuses %s, counts it and runs nothing', async (_name, headers) => {
    const usage = new Usage();
    overrideDeps({ log, usage });
    expect(await probe(JSON_PATH, { ...GOOD, headers })).toEqual([403, 'bad_origin']);
    expect(usage.take()['bad_origin']).toBe(1);
    expect(seen.inputs).toEqual([]);
    // A route without a body is checked too.
    expect(await probe('/api/probe/bytes', { method: 'DELETE', headers })).toEqual([
      403,
      'bad_origin',
    ]);
  });

  it('takes a request without an origin that the browser calls same-origin', async () => {
    const headers = { origin: null, 'sec-fetch-site': 'same-origin' };
    expect((await callRoutes(PROBES, JSON_PATH, { ...GOOD, headers })).status).toBe(200);
  });

  it('asks nothing of the origin of a GET or a HEAD', async () => {
    const headers = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' };
    for (const method of ['GET', 'HEAD'])
      expect((await callRoutes(PROBES, '/api/probe/1/read', { method, headers })).status).toBe(200);
  });

  it.each([null, 'text/plain', 'application/x-www-form-urlencoded', 'application/octet-stream'])(
    'refuses the type %s on a JSON route',
    async (type) => {
      const options = { ...GOOD, headers: { 'content-type': type } };
      expect(await probe(JSON_PATH, options)).toEqual([415, 'bad_type']);
    },
  );

  it.each(['\u{a0}', '\u{2000}', '\u{feff}'])(
    'refuses a type after the space %j',
    async (space) => {
      const options = { ...GOOD, headers: { 'content-type': `${space}application/json` } };
      expect(await probe(JSON_PATH, options)).toEqual([415, 'bad_type']);
    },
  );

  it('takes the type a route declares, in any case and with a charset', async () => {
    const json = { ...GOOD, headers: { 'content-type': 'Application/JSON; charset=utf-8' } };
    expect((await callRoutes(PROBES, JSON_PATH, json)).status).toBe(200);
    const bytes = { method: 'PUT', body: new Uint8Array([1, 2, 3]) };
    expect(await probe('/api/probe/bytes', bytes)).toEqual([415, 'bad_type']);
    const octet = { ...bytes, headers: { 'content-type': 'application/octet-stream' } };
    const taken = await callRoutes(PROBES, '/api/probe/bytes', octet);
    expect(await taken.json()).toEqual({ ok: true, input: 3 });
  });
});

describe('step 5, the pre-filter', () => {
  const PATH = '/api/probe/anonymous';

  it('asks by address and kind, and refuses for a minute', async () => {
    const rate = fakeRateLimit(false);
    overrideDeps({ log, rate });
    const headers = { 'cf-connecting-ip': '192.0.2.7' };
    const response = await callRoutes(PROBES, PATH, { ...GOOD, headers });
    expect(response.headers.get('retry-after')).toBe('60');
    expect(await problemOf(response)).toEqual([429, 'rate_limited']);
    expect(rate.asked).toEqual([['join', '192.0.2.7']]);
    expect(seen.inputs).toEqual([]);
    expect(JSON.stringify(log)).not.toContain('192.0.2.7');
  });

  it('comes after the body rules and asks only for the routes that have it', async () => {
    const rate = fakeRateLimit(false);
    overrideDeps({ log, rate });
    const long = { method: 'POST', body: 'x'.repeat(16_385) };
    expect(await probe(PATH, long)).toEqual([413, 'too_large']);
    expect((await callRoutes(PROBES, JSON_PATH, GOOD)).status).toBe(200);
    expect(rate.asked).toEqual([]);
  });

  it('holds an address on the routes that anyone may call, each kind by itself', async () => {
    const open = ROUTES.filter(({ auth }) => auth === 'none');
    const kinds: Record<string, string> = {};
    for (const { path, method } of open) {
      const rate = fakeRateLimit(false);
      overrideDeps({ log, rate });
      const headers = { 'cf-connecting-ip': '192.0.2.7' };
      await call(path, method === 'GET' ? {} : { method, body: {}, headers });
      if (rate.asked.length > 0) kinds[path] = String(rate.asked[0]?.[0]);
    }
    expect(kinds).toEqual({
      '/api/join/peek': 'join',
      '/api/join': 'join',
      '/api/auth/signin': 'signin',
      '/api/auth/reset': 'reset',
      '/api/auth/pwned-range': 'pwned',
      '/api/auth/passkey/options': 'passkey',
      '/api/auth/passkey/verify': 'passkey',
      '/api/invites/check': 'invite',
      '/api/auth/signup': 'signup',
      '/api/auth/recovery': 'recovery',
    });
  });

  it('comes before the environment pin, so that a flood asks the database nothing', async () => {
    const recorded = recordingDb(ledger());
    const wrong = { ...CONFIG, environment: 'staging', firebaseApiKey: 'k', vapidPublicKey: 'k' };
    const db = new CountingDb(recorded);
    overrideDeps({ log, rate: fakeRateLimit(false), env: wrong, db });
    expect(await probe(PATH, GOOD)).toEqual([429, 'rate_limited']);
    expect(recorded.calls).toEqual([]);
    overrideDeps({ log, rate: fakeRateLimit(true), env: wrong });
    expect(await probe(PATH, GOOD)).toEqual([503, 'misconfigured']);
  });

  it('passes the address to the binding only, one key for each kind, and allows without one', async () => {
    const keys: string[] = [];
    const binding = {
      limit: ({ key }: { key: string }) => {
        keys.push(key);
        return Promise.resolve({ success: key.startsWith('join') });
      },
    };
    const limit = anonLimit(binding);
    expect(await limit.allow('join', '192.0.2.7')).toBe(true);
    expect(await limit.allow('reset', '192.0.2.7')).toBe(false);
    expect(keys).toEqual(['join:192.0.2.7', 'reset:192.0.2.7']);
    expect(await anonLimit(undefined).allow('join', '192.0.2.7')).toBe(true);
    // The test environment has no binding.
    expect((await callRoutes(PROBES, PATH, GOOD)).status).toBe(200);
  });
});

describe('step 7, validation', () => {
  it('answers 400 with paths and codes only', async () => {
    const body = { name: 'Ana', n: 'SENTINEL', SENTINEL: 1 };
    const response = await callRoutes(PROBES, JSON_PATH, { method: 'POST', body });
    const text = await response.clone().text();
    expect(await problemOf(response)).toEqual([
      400,
      'invalid',
      {
        issues: [
          { path: 'n', code: 'type' },
          { path: '', code: 'unknown_key' },
        ],
      },
    ]);
    expect(text).not.toContain('SENTINEL');
    expect(seen.inputs).toEqual([]);
  });

  it('answers 422 for a name', async () => {
    expect(await probe(JSON_PATH, { method: 'POST', body: { name: '' } })).toEqual([
      422,
      'name_invalid',
      { reason: 'invalid', issues: [{ path: 'name', code: 'name_invalid' }] },
    ]);
  });

  it.each(['{', '', '{"name":"Ana"} x', new Uint8Array([0x22, 0xff, 0x22])])(
    'answers 400 for a body that is no JSON',
    async (body) => {
      expect(await probe('/api/probe/raw', { method: 'POST', body })).toEqual([
        400,
        'invalid',
        { issues: [{ path: 'body', code: 'invalid' }] },
      ]);
    },
  );

  it('checks the query of a GET, and gives the handler its parameters', async () => {
    const ok = await callRoutes(PROBES, '/api/probe/a%20b/read?before=7');
    expect(await ok.json()).toEqual({ ok: true, input: { before: '7' } });
    expect(seen.params).toEqual([{ id: 'a b' }]);
    expect(await probe('/api/probe/a/read?SENTINEL=1')).toEqual([
      400,
      'invalid',
      { issues: [{ path: '', code: 'unknown_key' }] },
    ]);
  });
});

describe('failures', () => {
  it('answers 500 with the request id for a throw, and logs its name and code only', async () => {
    const lines = consoleLines();
    const headers = { 'cf-ray': '8f0c1d2e3f4a5b6c-IAD' };
    const error = new TypeError('SENTINEL');
    const response = await callRoutes(throwing(error), '/api/probe/throws', { headers });
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({
      type: `${ORIGIN}/errors/internal`,
      title: 'Internal error',
      status: 500,
      code: 'internal',
      details: { rid: '8f0c1d2e3f4a5b6c-IAD' },
    });
    expect(log.errors).toEqual([{ rid: '8f0c1d2e3f4a5b6c-IAD', name: 'TypeError', code: 'none' }]);
    expect(JSON.stringify([body, log, lines])).not.toContain('SENTINEL');
    // What is thrown need not be an error.
    const odd = await callRoutes(throwing('SENTINEL'), '/api/probe/throws');
    expect(await odd.text()).not.toContain('SENTINEL');
    expect(odd.status).toBe(500);
  });

  it('answers 503 until midnight UTC when the database has used up its day', async () => {
    const quota = new DbError('quota');
    // 2026-10-15T23:58:30Z, 90 seconds before the next day.
    overrideDeps({ log, clock: testClock(TEST_EPOCH + 86_400_000 - 90_000) });
    const response = await callRoutes(throwing(quota), '/api/probe/throws');
    expect(response.headers.get('retry-after')).toBe('90');
    expect(await response.json()).toMatchObject({ code: 'quota_exhausted', retry_after: 90 });
    const other = await callRoutes(throwing(new DbError('limit', 'params')), '/api/probe/throws');
    expect(other.status).toBe(500);
    expect(log.errors.map(({ code }) => code)).toEqual(['db_quota', 'params']);
  });

  it('answers what a handler fails with, its headers and its cookies included', async () => {
    const route = defineRoute({
      method: 'GET',
      path: '/api/probe/fails',
      auth: 'none',
      body: null,
      limits: [],
      schema: null,
      handler: (ctx) => {
        ctx.setCookies.push('a=1; Path=/', 'b=2; Path=/');
        return fail('busy', { retryAfter: 2, details: { n: 1 }, headers: { 'X-Test': 'y' } });
      },
    });
    const response = await callRoutes([route], '/api/probe/fails');
    expect(response.headers.get('x-test')).toBe('y');
    expect(response.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect(await response.json()).toEqual({
      type: `${ORIGIN}/errors/busy`,
      title: 'Busy',
      status: 409,
      code: 'busy',
      retry_after: 2,
      details: { n: 1 },
    });
    expect(log.errors).toEqual([]);
  });

  it('has a last catch around the request and the cron run', async () => {
    const lines = consoleLines();
    // The pieces of the pipeline itself cannot be made, so no step of it can answer.
    overrideDeps({
      get log(): never {
        throw new RangeError('SENTINEL');
      },
    });
    const response = await call('/api/health');
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).not.toContain('SENTINEL');
    const line = ['{"rid":"","name":"RangeError","code":"none"}'];
    expect(lines).toEqual([line]);
    await worker.scheduled(createScheduledController(), env as Env);
    expect(lines).toEqual([line, line]);
  });
});

describe('the log', () => {
  it('writes one line for each request, with the template of its route', async () => {
    const headers = { 'cf-ray': 'abc-IAD' };
    await callRoutes(PROBES, '/api/probe/SENTINEL/read?before=SENTINEL', { headers });
    expect(log.requests).toEqual([
      {
        rid: 'abc-IAD',
        route: '/api/probe/:id/read',
        method: 'GET',
        status: 200,
        code: null,
        q: expect.any(Number) as number,
        rr: expect.any(Number) as number,
        rw: 0,
        ext: 0,
        kind: 'none',
        dev: null,
        cold: expect.any(Boolean) as boolean,
        ms: expect.any(Number) as number,
        env: 'dev',
        build: 'unset',
      },
    ]);
    await callRoutes(PROBES, JSON_PATH, { method: 'POST', body: { name: 'SENTINEL', x: 1 } });
    await callRoutes(PROBES, '/api/SENTINEL');
    await callRoutes(PROBES, JSON_PATH, { method: 'PATCH' });
    expect(log.requests).toHaveLength(4);
    // Only the first request of an isolate is cold.
    expect(log.requests.slice(1).map(({ cold }) => cold)).toEqual([false, false, false]);
    expect(JSON.stringify(log)).not.toContain('SENTINEL');
  });

  it.each(['SENTINEL.x', 'SENTINEL x', '{"a":1}', 'S'.repeat(41)])(
    'takes the request id %j for none',
    async (ray) => {
      const headers = { 'cf-ray': ray };
      const response = await callRoutes(throwing(new Error('x')), '/api/probe/throws', { headers });
      expect(await problemOf(response)).toEqual([500, 'internal', { rid: '' }]);
      expect([log.requests[0]?.rid, log.errors[0]?.rid]).toEqual(['', '']);
    },
  );

  it('counts what the work after the answer costs, and logs its failure by name', async () => {
    const waiting = (after: (db: { all(sql: string): Promise<unknown> }) => Promise<unknown>) =>
      defineRoute({
        method: 'GET',
        path: '/api/probe/waits',
        auth: 'none',
        body: null,
        limits: [],
        schema: null,
        handler: async (ctx) => {
          await ctx.deps.db.all('SELECT 1');
          ctx.wait(after(ctx.deps.db));
          return new Response('{}');
        },
      }) satisfies RouteDef;
    await callRoutes([waiting((db) => db.all('SELECT 2'))], '/api/probe/waits');
    const before = log.requests[0]?.q ?? 0;
    expect(before).toBeGreaterThanOrEqual(2);
    const failing = waiting(() => Promise.reject(new TypeError('SENTINEL')));
    const response = await callRoutes([failing], '/api/probe/waits');
    expect(response.status).toBe(200);
    expect(log.requests[1]?.q).toBe(1);
    expect(log.errors).toEqual([{ rid: '', name: 'TypeError', code: 'none' }]);
  });
});
