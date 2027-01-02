import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { httpTransport, type FetchFn } from '../../../src/lib/sync/transport';

const JSON_TYPE = 'application/json; charset=utf-8';
const PROBLEM = 'application/problem+json; charset=utf-8';

/** A fetch that gives answers in order, an error for null, and keeps what it was asked. */
function fake(answers: (Response | null)[]): {
  calls: { url: string; init: Parameters<FetchFn>[1] }[];
  fetchFn: FetchFn;
} {
  const calls: { url: string; init: Parameters<FetchFn>[1] }[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push({ url, init });
    const answer = answers.shift();
    if (answer === undefined) throw new Error('no answer left');
    return answer === null ? Promise.reject(new TypeError('network')) : Promise.resolve(answer);
  };
  return { calls, fetchFn };
}

/** An answer with a body and a type. */
function answer(status: number, body: unknown, type: string, more: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, { status, headers: { 'Content-Type': type, ...more } });
}

/** A page of Cloudflare's own. */
const page = (status: number): Response => answer(status, '<html>1102</html>', 'text/html');

const SYNC = { method: 'POST', path: '/api/sync', body: { tag: null } };
const SIGNIN = { method: 'POST', path: '/api/auth/signin', body: { a: 1 } };

describe('the transport over fetch', () => {
  it('sends JSON to its own origin, with the cookie and past every cache', async () => {
    const { calls, fetchFn } = fake([answer(200, { now: 1 }, JSON_TYPE)]);
    const reply = await httpTransport(fetchFn, 'https://pitchkin.example.com').send(SYNC);
    expect(reply).toEqual({ kind: 'ok', body: { now: 1 } });
    expect(calls).toEqual([
      {
        url: 'https://pitchkin.example.com/api/sync',
        init: {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: '{"tag":null}',
        },
      },
    ]);
  });

  it('sends no body and no type with a read', async () => {
    const { calls, fetchFn } = fake([answer(200, {}, JSON_TYPE)]);
    await httpTransport(fetchFn, '').send({ method: 'GET', path: '/api/health' });
    expect(calls[0]?.init).toEqual({
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: {},
    });
  });

  it.each([
    [
      'a problem with a wait and details',
      () => answer(413, { code: 'too_heavy', details: { allowed: 10 } }, PROBLEM),
      {
        kind: 'problem',
        status: 413,
        code: 'too_heavy',
        retryAfter: null,
        details: { allowed: 10 },
      },
    ],
    [
      'a wait in the body',
      () => answer(429, { code: 'daily_cap', retry_after: 60 }, PROBLEM),
      { kind: 'problem', status: 429, code: 'daily_cap', retryAfter: 60 },
    ],
    [
      'a wait in the header',
      () => answer(503, { code: 'maintenance' }, PROBLEM, { 'Retry-After': '300' }),
      { kind: 'problem', status: 503, code: 'maintenance', retryAfter: 300 },
    ],
    [
      'a wait that is no number',
      () =>
        answer(429, { code: 'rate_limited', retry_after: 'soon' }, PROBLEM, {
          'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT',
        }),
      { kind: 'problem', status: 429, code: 'rate_limited', retryAfter: null },
    ],
    [
      'a problem without a code',
      () => answer(405, { status: 405 }, PROBLEM),
      { kind: 'problem', status: 405, code: 'unknown', retryAfter: null },
    ],
    ['a page with 429', () => page(429), { kind: 'blocked', status: 429 }],
    ['a page with 403', () => page(403), { kind: 'blocked', status: 403 }],
    ['a page with 503', () => page(503), { kind: 'blocked', status: 503 }],
    ['a page with 404', () => page(404), { kind: 'blocked', status: 404 }],
    ['a problem cut short', () => answer(500, '{"code":"inter', PROBLEM), { kind: 'offline' }],
    // A hotel's sign-in page answers 200 to everything.
    ['a page with 200', () => page(200), { kind: 'offline' }],
    ['an answer cut short', () => answer(200, '{"now":1,"gro', JSON_TYPE), { kind: 'offline' }],
    ['no network', () => null, { kind: 'offline' }],
  ])('reads %s', async (_name, make, expected) => {
    const { fetchFn, calls } = fake([make()]);
    expect(await httpTransport(fetchFn, '').send(SYNC)).toEqual(expected);
    expect(calls).toHaveLength(1);
  });

  it.each([500, 503])(
    'asks again once, at once, when a sign-in meets a page with %i',
    async (status) => {
      const { fetchFn, calls } = fake([page(status), answer(200, { ok: true }, JSON_TYPE)]);
      const reply = await httpTransport(fetchFn, '').send(SIGNIN);
      expect(reply).toEqual({ kind: 'ok', body: { ok: true } });
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual(calls[0]);
      const twice = fake([page(status), page(status)]);
      expect(await httpTransport(twice.fetchFn, '').send(SIGNIN)).toEqual({
        kind: 'blocked',
        status,
      });
      expect(twice.calls).toHaveLength(2);
    },
  );

  /** Whether a request that met a page may be sent again: never one that uses something up. */
  const REPEATED: Record<string, boolean> = {
    '/api/auth/signin': true,
    '/api/auth/passkey/options': true,
    '/api/auth/reset': true,
    '/api/auth/recovery': false,
    '/api/auth/signup': false,
    '/api/auth/passkey/verify': false,
    '/api/auth/fresh': false,
    '/api/auth/password-changed': false,
    '/api/auth/signout': false,
    '/api/auth/pwned-range': false,
  };

  it('has decided for every route of the sign-in whether it repeats it', () => {
    const routes = readFileSync('apps/worker/src/routes.ts', 'utf8');
    const paths = [...routes.matchAll(/'(\/api\/auth\/[^']+)'/g)].map(([, path]) => path);
    expect([...new Set(paths)].sort()).toEqual(Object.keys(REPEATED).sort());
  });

  it.each(Object.entries(REPEATED))('repeats %s after a page: %s', async (path, isRepeated) => {
    const { fetchFn, calls } = fake([page(503), answer(200, {}, JSON_TYPE)]);
    const reply = await httpTransport(fetchFn, '').send({ method: 'POST', path, body: {} });
    expect(reply.kind).toBe(isRepeated ? 'ok' : 'blocked');
    expect(calls).toHaveLength(isRepeated ? 2 : 1);
  });

  it.each([
    ['a sync', SYNC, page(500)],
    ['a sign-in that meets a limit', SIGNIN, page(429)],
    ['a sign-in with our own error', SIGNIN, answer(503, { code: 'maintenance' }, PROBLEM)],
    ['a sign-in without a network', SIGNIN, null],
  ])('does not repeat %s', async (_name, request, first) => {
    const { fetchFn, calls } = fake([first]);
    expect((await httpTransport(fetchFn, '').send(request)).kind).not.toBe('ok');
    expect(calls).toHaveLength(1);
  });
});
