import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { defineRoute } from '../../src/route';
import { memoryLogger } from '../helpers/fakes';
import { call, callRoutes } from '../helpers/request';
import { throwing } from '../helpers/routes';

afterEach(() => overrideDeps(null));

/** Every header of an answer but its type. */
const SET = {
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex, nofollow',
};
const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };
const PROBLEM_TYPE = { 'content-type': 'application/problem+json; charset=utf-8' };

/** All headers of an answer; its length is the runtime's to add. */
function headersOf(response: Response): Record<string, string> {
  const headers = Object.fromEntries(response.headers);
  delete headers['content-length'];
  return headers;
}

describe('the headers of an answer', () => {
  it('are exactly the same on a 200, a 404, a 500 and a 503', async () => {
    const ok = await call('/api/health');
    expect([ok.status, headersOf(ok)]).toEqual([200, { ...SET, ...JSON_TYPE }]);
    const missing = await call('/api/nothing');
    expect([missing.status, headersOf(missing)]).toEqual([404, { ...SET, ...PROBLEM_TYPE }]);
    overrideDeps({ log: memoryLogger() });
    const broken = await callRoutes(throwing(new Error('x')), '/api/probe/throws');
    expect([broken.status, headersOf(broken)]).toEqual([500, { ...SET, ...PROBLEM_TYPE }]);
    overrideDeps({ log: memoryLogger(), env: { ...parseConfig(env), maintenance: true } });
    const frozen = await callRoutes(throwing(new Error('x')), '/api/probe/throws');
    expect([frozen.status, headersOf(frozen)]).toEqual([
      503,
      { ...SET, ...PROBLEM_TYPE, 'retry-after': '300' },
    ]);
  });

  it('are set whatever a handler answers with', async () => {
    const careless = defineRoute({
      method: 'GET',
      path: '/api/probe/careless',
      auth: 'none',
      body: null,
      limits: [],
      schema: null,
      handler: () =>
        Promise.resolve(
          new Response('{"a":1}', {
            status: 201,
            headers: { 'Cache-Control': 'public, max-age=9' },
          }),
        ),
    });
    const response = await callRoutes([careless], '/api/probe/careless');
    expect([response.status, headersOf(response)]).toEqual([201, { ...SET, ...JSON_TYPE }]);
    expect(await response.text()).toBe('{"a":1}');
  });
});
