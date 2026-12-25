import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { parseConfig, type Config } from '../../src/env';
import { cloudflareAnalytics, type Analytics } from '../../src/ports/analytics';
import { consoleLogger } from '../../src/ports/logger';
import type { Send } from '../../src/ports/upstream';
import { consoleLines, memoryLogger } from '../helpers/fakes';
import { HOUR, MINUTE, queue, QUIET, runAt, waiting } from '../helpers/jobs';
import { emptyLedger, rowsOf } from '../helpers/signin';

const TOKEN = 'SENTINEL-token';
const config: Config = {
  ...parseConfig(env),
  cfAccountId: '0123456789abcdef0123456789abcdef',
  cfAnalyticsToken: TOKEN,
};

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.prepare('DELETE FROM usage_daily').run();
});
afterEach(() => overrideDeps(null));

/** What Cloudflare answers for an account. */
const answers = (account: object): object => ({
  data: { viewer: { accounts: [account] } },
  errors: null,
});
const GOOD = answers({
  d1: [{ sum: { rowsRead: 1_000, rowsWritten: 20 } }, { sum: { rowsRead: 500, rowsWritten: 3 } }],
  workers: [{ sum: { requests: 77 } }],
});
/** Cloudflare's API, which gives one answer and keeps what it was asked. */
function api(body: unknown, status = 200): { port: Analytics; calls: [string, RequestInit][] } {
  const calls: [string, RequestInit][] = [];
  const send: Send = (url, init) => {
    calls.push([url, init]);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return { port: cloudflareAnalytics(config, memoryLogger(), send), calls };
}

describe("Cloudflare's own numbers", () => {
  it('are asked for the account and the day so far, in one call', async () => {
    const { port, calls } = api(GOOD);
    expect(await port.today(QUIET)).toEqual({ requests: 77, rowsRead: 1_500, rowsWritten: 23 });
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.cloudflare.com/client/v4/graphql');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    const { query, variables } = JSON.parse(init.body as string) as {
      query: string;
      variables: object;
    };
    expect(query).toContain('d1AnalyticsAdaptiveGroups');
    expect(query).toContain('workersInvocationsAdaptive');
    expect(variables).toEqual({
      account: config.cfAccountId,
      day: '2026-10-15',
      from: '2026-10-15T00:00:00.000Z',
      to: '2026-10-15T00:31:00.000Z',
    });
  });

  it('may have no rows, but never no request: the one that asks is one', async () => {
    const day = (workers: object[]): ReturnType<Analytics['today']> =>
      api(answers({ d1: [], workers })).port.today(QUIET);
    expect(await day([{ sum: { requests: 1 } }])).toEqual({
      requests: 1,
      rowsRead: 0,
      rowsWritten: 0,
    });
    expect(await day([])).toBe('failed');
    expect(await day([{ sum: { requests: 0 } }])).toBe('failed');
  });

  it('are not asked for without a token or an account', async () => {
    const send = vi.fn();
    for (const missing of [{ cfAnalyticsToken: '' }, { cfAccountId: '' }]) {
      const port = cloudflareAnalytics({ ...config, ...missing }, memoryLogger(), send);
      expect(await port.today(QUIET)).toBe('off');
    }
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['401', {}, 401],
    ['403', {}, 403],
    [
      'a refusal inside a good answer',
      { data: null, errors: [{ extensions: { code: 'authz' } }] },
      200,
    ],
  ])('are refused with %s', async (_, body, status) => {
    expect(await api(body, status).port.today(QUIET)).toBe('auth');
  });

  it.each([
    ['another status', GOOD, 500],
    ['an error', { data: null, errors: [{ message: 'SENTINEL' }] }, 200],
    ['no account', { data: { viewer: { accounts: [] } }, errors: null }, 200],
    ['a number that is none', answers({ d1: [{ sum: { rowsRead: '1' } }], workers: [] }), 200],
    ['a number below 0', answers({ d1: [], workers: [{ sum: { requests: -1 } }] }), 200],
    ['no list', answers({ d1: null, workers: [] }), 200],
    ['nothing', null, 200],
  ])('fail with %s', async (_, body, status) => {
    expect(await api(body, status).port.today(QUIET)).toBe('failed');
  });

  it('put neither the token nor what was answered into the log', async () => {
    const lines = consoleLines();
    const sends: Send[] = [
      () => Promise.reject(new Error(`SENTINEL ${TOKEN}`)),
      () => Promise.resolve(new Response('SENTINEL', { status: 500 })),
      () => Promise.resolve(new Response('SENTINEL')),
    ];
    for (const send of sends)
      expect(await cloudflareAnalytics(config, consoleLogger, send).today(QUIET)).toBe('failed');
    expect(lines).toHaveLength(3);
    expect(JSON.stringify(lines)).toContain('analytics_failed');
    expect(JSON.stringify(lines)).not.toContain('SENTINEL');
  });
});

describe('the hourly job', () => {
  const NEXT = TEST_EPOCH + HOUR + 5 * MINUTE;
  /** Runs the job with an answer. */
  async function hourly(answer: Awaited<ReturnType<Analytics['today']>>): Promise<string[]> {
    await queue({ id: 'analytics:hourly', kind: 'analytics' });
    const analytics = { today: () => Promise.resolve(answer) };
    const { outcomes, ext } = await runAt(QUIET, undefined, { analytics });
    // The call shares the limit of the queries, so it must be counted.
    expect(ext).toBe(1);
    return [...outcomes];
  }
  /** The totals of the day. */
  const totals = async (): Promise<Record<string, unknown>> =>
    Object.fromEntries((await rowsOf('usage_daily')).map(({ metric, value }) => [metric, value]));

  it('puts them in the place of the estimates, and comes back the next hour', async () => {
    await env.LEDGER.prepare(
      "INSERT INTO usage_daily VALUES ('2026-10-15', 'd1_rows_read', 9), ('2026-10-15', 'join', 4), ('2026-10-14', 'requests', 5)",
    ).run();
    expect(await hourly({ requests: 1_000, rowsRead: 5_000, rowsWritten: 300 })).toEqual(['again']);
    const { join, requests, d1_rows_read: read, d1_rows_written: written } = await totals();
    expect(join).toBe(4);
    // The run itself adds what it cost.
    expect(Number(requests)).toBeGreaterThanOrEqual(1_000);
    expect(Number(requests)).toBeLessThan(1_010);
    expect(Number(read)).toBeGreaterThanOrEqual(5_000);
    expect(Number(read)).toBeLessThan(5_100);
    expect(Number(written)).toBeGreaterThanOrEqual(300);
    expect(Number(written)).toBeLessThan(400);
    expect(await waiting()).toEqual({
      'analytics:hourly': { due_at: NEXT, attempts: 0, last_error: null, payload: null },
    });
  });

  it('never puts less in their place than is there: they come late', async () => {
    await env.LEDGER.prepare(
      "INSERT INTO usage_daily VALUES ('2026-10-15', 'requests', 49000), ('2026-10-15', 'd1_rows_written', 60000), ('2026-10-15', 'd1_rows_read', 10)",
    ).run();
    await hourly({ requests: 40_000, rowsRead: 5_000, rowsWritten: 300 });
    const { requests, d1_rows_read: read, d1_rows_written: written } = await totals();
    expect(Number(requests)).toBeGreaterThanOrEqual(49_000);
    expect(Number(written)).toBeGreaterThanOrEqual(60_000);
    expect(Number(read)).toBeGreaterThanOrEqual(5_000);
  });

  it('tells the owner when they cannot be had for a day in a row, and not before', async () => {
    let answer: Awaited<ReturnType<Analytics['today']>> = 'failed';
    const analytics = { today: () => Promise.resolve(answer) };
    const told = async (from: number, hours: number): Promise<number[]> => {
      const at: number[] = [];
      for (let hour = from; hour < from + hours; hour += 1) {
        await runAt(NEXT + hour * HOUR + 7 * MINUTE, undefined, { analytics });
        const raised = Object.keys(await waiting()).some((id) => id.includes('analytics_auth'));
        await env.LEDGER.prepare("DELETE FROM jobs WHERE id <> 'analytics:hourly'").run();
        if (raised) at.push(hour);
      }
      return at;
    };
    await queue({ id: 'analytics:hourly', kind: 'analytics' });
    expect(await told(0, 20)).toEqual([]);
    answer = { requests: 1, rowsRead: 1, rowsWritten: 1 };
    expect(await told(20, 1)).toEqual([]);
    answer = 'failed';
    expect(await told(21, 26)).toEqual([45, 46]);
  });

  it('tells the owner of a token that is refused', async () => {
    expect(await hourly('auth')).toEqual(['again']);
    expect(Object.keys(await waiting()).sort()).toEqual([
      'analytics:hourly',
      'owner_alert:analytics_auth:2026-10-15',
    ]);
  });

  it.each(['failed', 'off'] as const)('stores nothing when it is %s', async (answer) => {
    expect(await hourly(answer)).toEqual(['again']);
    expect(await waiting()).toMatchObject({ 'analytics:hourly': { due_at: NEXT, attempts: 0 } });
    expect(Number((await totals())['requests'])).toBeLessThan(5);
  });
});
