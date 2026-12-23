import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overrideDeps, type Deps } from '../../src/deps';
import { pwnedPasswords } from '../../src/ports/pwned';
import { memoryLogger } from '../helpers/fakes';
import { problemOf } from '../helpers/request';
import { emptyLedger, expectBudget, post, rowsOf } from '../helpers/signin';
import { fakePwned, withTokens } from '../helpers/tokens';
import { makeDevice } from '../helpers/world';

const LIST = '0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n00D4F6E8FA6EECAD2A3AA415EEC418D38EC:0';

let log = memoryLogger();
let pwned = fakePwned(LIST);

/** Replaces some parts beside the fixed time, the log and the list. */
const given = (partial: Partial<Deps> = {}): void => {
  withTokens({ log, clock: testClock(TEST_EPOCH), pwned, ...partial });
};
beforeEach(async () => {
  log = memoryLogger();
  pwned = fakePwned(LIST);
  await emptyLedger();
  given();
});
afterEach(() => overrideDeps(null));

/** Asks for the breached passwords of a prefix. */
const ask = (cookie?: string, prefix = 'a1b2C'): Promise<Response> =>
  post('/api/auth/pwned-range', { prefix }, cookie);

describe('the list of breached passwords', () => {
  it('is passed on for a prefix, which is stored and logged nowhere', async () => {
    expect(await (await ask()).json()).toEqual({ range: LIST });
    expect(pwned.asked).toEqual(['A1B2C']);
    expect((await rowsOf('counters')).map((row) => row['bucket'])).toEqual(['pwned:*']);
    expect(JSON.stringify([log.requests, log.errors])).not.toMatch(/a1b2c/i);
  });

  it('is null when it cannot be had, so that nobody is kept out', async () => {
    given({ pwned: fakePwned(null) });
    const response = await ask();
    expect([response.status, await response.json()]).toEqual([200, { range: null }]);
  });

  it('answers one phone 10 times a day', async () => {
    const device = await makeDevice();
    for (let i = 0; i < 10; i += 1) expect((await ask(device.cookie)).status).toBe(200);
    const response = await ask(device.cookie);
    expect(response.headers.get('retry-after')).not.toBeNull();
    expect(await problemOf(response)).toEqual([429, 'rate_limited']);
    expect(pwned.asked).toHaveLength(10);
    expect((await ask((await makeDevice()).cookie)).status).toBe(200);
    // What was refused to one phone was not taken from everyone.
    const all = (await rowsOf('counters')).find((row) => row['bucket'] === 'pwned:*');
    expect(all?.['n']).toBe(11);
  });

  it('answers everyone together 300 times a day', async () => {
    await ask();
    expect(await rowsOf('counters')).toMatchObject([{ bucket: 'pwned:*', n: 1 }]);
    // The 298 after the first are not sent: that many requests take seconds.
    await env.LEDGER.prepare('UPDATE counters SET n = 299').run();
    expect((await ask()).status).toBe(200);
    expect(await problemOf(await ask())).toEqual([429, 'rate_limited']);
    expect(pwned.asked).toHaveLength(2);
  });

  it('takes 5 hex characters and nothing else', async () => {
    for (const prefix of ['a1b2', 'a1b2c3', 'g1b2c', '../..'])
      expect((await ask(undefined, prefix)).status).toBe(400);
    expect(pwned.asked).toEqual([]);
  });

  it('stays in its budget', async () => {
    const device = await makeDevice();
    await expectBudget('POST /api/auth/pwned-range#counted', given, () => ask(device.cookie));
  });
});

describe('the service behind it', () => {
  it('is asked with padding and for 3 seconds at most', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const sent: [string, RequestInit][] = [];
    const service = pwnedPasswords(log, (url, init) => {
      sent.push([url, init]);
      return Promise.resolve(new Response(LIST));
    });
    expect(await service.range('A1B2C')).toBe(LIST);
    const [[url, init] = ['', {}]] = sent;
    expect(url).toBe('https://api.pwnedpasswords.com/range/A1B2C');
    expect(new Headers(init.headers).get('add-padding')).toBe('true');
    expect(init.method ?? 'GET').toBe('GET');
    // Only this address learns the prefix.
    expect(init.redirect).toBe('manual');
    expect(timeout).toHaveBeenCalledWith(3_000);
    expect(init.signal).toBe(timeout.mock.results[0]?.value);
    timeout.mockRestore();
  });

  it('gives at most 100,000 characters', async () => {
    const service = (text: string) =>
      pwnedPasswords(log, () => Promise.resolve(new Response(text)));
    expect(await service('x'.repeat(100_000)).range('A1B2C')).toHaveLength(100_000);
    expect(await service('x'.repeat(100_001)).range('A1B2C')).toHaveLength(100_000);
  });

  it.each<[string, () => Promise<Response>]>([
    ['an error', () => Promise.resolve(new Response('SENTINEL', { status: 503 }))],
    ['a refusal', () => Promise.resolve(new Response('SENTINEL', { status: 403 }))],
    ['a redirect', () => Promise.resolve(new Response(null, { status: 302 }))],
    ['a timeout', () => Promise.reject(new DOMException('SENTINEL', 'TimeoutError'))],
  ])('that answers with %s gives null and a fixed code in the log', async (_, answer) => {
    expect(await pwnedPasswords(log, answer).range('A1B2C')).toBeNull();
    expect(log.errors).toEqual([{ rid: '', name: 'UpstreamError', code: 'pwned_failed' }]);
  });
});
