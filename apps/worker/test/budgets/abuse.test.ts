import type { PhoneOp, SyncReply } from '@pitchkin/engine';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import { overrideDeps } from '../../src/deps';
import type { RequestLine } from '../../src/ports/logger';
import { person, visitor, type Who } from '../helpers/apply';
import { dumpAll } from '../helpers/db';
import { ANA, askJoin, BO, newId, run, shared } from '../helpers/join';
import { bill, puts, seatNo, TODAY } from '../helpers/plan';
import { askBoot, askHistory, fillThings } from '../helpers/reads';
import { call, problemOf } from '../helpers/request';
import { emptyLedger } from '../helpers/signin';
import { given, log, post, send } from '../helpers/sync';
import { fakePasswords, fakePwned, withTokens } from '../helpers/tokens';

beforeEach(async () => {
  await emptyLedger();
  given();
});
afterEach(() => overrideDeps(null));

/** The most rows that a refused request reads. */
const LITTLE = 18;

/** The line of the last request. */
const lastLine = (): RequestLine => log.requests.at(-1) as RequestLine;
/** Asks for something that must be refused, for next to nothing, and gives the status and the code. */
async function refusedFor(ask: () => Promise<Response>): Promise<unknown[]> {
  const before = await dumpAll();
  const response = await ask();
  expect(lastLine().rr).toBeLessThanOrEqual(LITTLE);
  expect(lastLine().rw).toBe(0);
  expect(await dumpAll()).toEqual(before);
  return (await problemOf(response)).slice(0, 2);
}
/** Puts what a device used of its day at a number. */
const used = (who: Who, column: 'ops' | 'rows', n: number): Promise<unknown> =>
  column === 'ops'
    ? run('UPDATE devices SET ops_day = ?2, ops_n = ?3 WHERE id = ?1', who.device, TODAY, n)
    : run('UPDATE devices SET rows_day = ?2, rows_n = ?3 WHERE id = ?1', who.device, TODAY, n);
/** Puts a counter of today at a number. */
const setTo = (bucket: string, n: number): Promise<unknown> =>
  run(
    'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, ?2, ?3, ?4)',
    bucket,
    TEST_EPOCH,
    n,
    TEST_EPOCH + 86_400_000,
  );
const postTo = (path: string, body: object, cookie?: string): Promise<Response> =>
  call(path, { method: 'POST', body, cookie });

describe('a phone that loads whole groups again and again', () => {
  it('is stopped by the rows of its day, a page after them at most', async () => {
    const guest = await visitor();
    const groups: string[] = [];
    // Thirty groups of 600 things: three whole loads of each would be far more than the day.
    for (let i = 0; i < 30; i += 1) {
      const { g } = await shared();
      await fillThings(g, 606);
      await run(
        'INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, created_at) VALUES (?1, ?2, ?3, 1, 1)',
        guest.device,
        g,
        BO,
      );
      groups.push(g);
    }
    given();
    const refusals = new Set<string>();
    let served = 0;
    for (let round = 0; round < 4; round += 1)
      for (const g of groups) {
        let after: string | undefined;
        do {
          const response = await askBoot(guest, g, after);
          const { code, after: next } = (await response.json()) as {
            code?: string;
            after?: string;
          };
          after = next ?? undefined;
          if (response.status === 200) served += 1;
          else refusals.add(`${response.status} ${code}`);
        } while (after !== undefined);
      }
    const costs = log.requests.map(({ status, rr }) => ({ status, rr }));
    const sum = (status: number): number =>
      costs.filter((each) => each.status === status).reduce((all, { rr }) => all + rr, 0);
    const page = (BUDGETS['GET /api/groups/:group/bootstrap#first']?.read ?? 0) / 1.25;
    expect([...refusals]).toEqual(['429 daily_cap']);
    expect(served).toBeGreaterThan(40);
    expect(sum(200)).toBeGreaterThan(50_000);
    expect(sum(200)).toBeLessThanOrEqual(50_000 + page + served);
    const most = Math.max(...costs.filter(({ status }) => status === 429).map(({ rr }) => rr));
    expect(most).toBeLessThanOrEqual(LITTLE);
  }, 60_000);

  it('is stopped at its 4th load of one group, for next to nothing', async () => {
    const { g, ana } = await shared();
    await fillThings(g, 606);
    for (let i = 0; i < 3; i += 1) expect((await askBoot(ana, g)).status).toBe(200);
    expect(await refusedFor(() => askBoot(ana, g))).toEqual([429, 'daily_cap']);
  });

  it('gets its last page with one row left, and then nothing, on both ways to read', async () => {
    const { g, ana } = await shared();
    const guest = await visitor(g, BO);
    for (const [who, rows] of [
      [guest, 50_000],
      [ana, 100_000],
    ] as const) {
      await used(who, 'rows', rows - 1);
      expect((await askBoot(who, g)).status).toBe(200);
      expect(await refusedFor(() => askBoot(who, g))).toEqual([429, 'daily_cap']);
      expect(await refusedFor(() => askHistory(who, g, 3))).toEqual([429, 'daily_cap']);
    }
  });
});

describe('a phone that sends changes without an end', () => {
  it.each([
    ['guest', 300],
    ['account', 1_000],
  ] as const)(
    'lands the last change of the day of one %s, number %i, and no other',
    async (kind, n) => {
      const { g, ana } = await shared();
      const who = kind === 'guest' ? await visitor(g, BO) : ana;
      await used(who, 'ops', n - 1);
      const one = (): PhoneOp => {
        const e = newId();
        return puts(e, 0, bill(e, [BO, ANA]), { g });
      };
      const results = await send(who, [one(), one()]);
      expect(results.map(({ status }) => status)).toEqual([200, 429]);
      const before = await dumpAll();
      const response = await post(who, { ops: Array.from({ length: 50 }, one) });
      const { results: refused } = (await response.json()) as SyncReply;
      expect(refused).toHaveLength(50);
      expect(new Set(refused.map((each) => ('code' in each ? each.code : '')))).toEqual(
        new Set(['daily_cap']),
      );
      // What was read to refuse them counts for the rows of the day, which end too.
      expect(lastLine().rw).toBe(1);
      const { ops, entities, groups } = await dumpAll();
      expect([ops, entities, groups]).toEqual([before.ops, before.entities, before.groups]);
      expect(lastLine().rr).toBeLessThanOrEqual(120);
    },
  );

  it('is told that a request weighs too much before anything of it is checked', async () => {
    const ana = await person();
    const claims = Object.fromEntries(Array.from({ length: 98 }, (_, i) => [seatNo(i), 1]));
    const items = { lines: Array.from({ length: 52 }, () => ({ claims })), claimOpen: 0 };
    const heavy = puts(newId(), 0, { owed: claims, items });
    // The body is wrong too, which only the check of its fields would find.
    const ask = (): Promise<Response> => post(ana, { ops: [heavy], cursors: 'no map' as never });
    expect(await refusedFor(ask)).toEqual([413, 'too_heavy']);
    expect(lastLine().q).toBeLessThanOrEqual(1);
  });
});

/** Each counter of a route, one before its limit: what it counts, its number, and the request. */
const COUNTERS: [
  name: string,
  bucket: (ana: Who, g: string) => string,
  limit: number,
  ask: (ana: Who, g: string) => Promise<Response>,
  last: number,
  refusal: [number, string],
][] = [
  [
    'joins of a group',
    (_, g) => `join:${g}:0`,
    30,
    (_, g) => askJoin(g, { seat: BO }),
    200,
    [429, 'rate_limited'],
  ],
  [
    'wrong recovery codes of a phone',
    ({ device }) => `recovery_fail:${device}`,
    10,
    ({ cookie }) => postTo('/api/auth/recovery', { code: 'A'.repeat(16), locale: 'en' }, cookie),
    401,
    [429, 'rate_limited'],
  ],
  [
    'looks at breached passwords of a phone',
    ({ device }) => `pwned:${device}`,
    10,
    ({ cookie }) => postTo('/api/auth/pwned-range', { prefix: 'ABCDE' }, cookie),
    200,
    [429, 'rate_limited'],
  ],
  [
    'looks at breached passwords of everybody',
    () => 'pwned:*',
    300,
    () => postTo('/api/auth/pwned-range', { prefix: 'ABCDE' }),
    200,
    [429, 'rate_limited'],
  ],
  [
    'emails for a new password of everybody',
    () => 'reset:*',
    50,
    // Only addresses of accounts count against this one.
    async ({ account }) => {
      const email = 'ana@example.com';
      await run('UPDATE accounts SET email = ?2 WHERE id = ?1', account, email);
      return postTo('/api/auth/reset', { email, locale: 'en' });
    },
    200,
    [429, 'reset_busy'],
  ],
];

describe('a counter one before its limit', () => {
  it.each(COUNTERS)('lets one more of the %s through', async (_, bucket, limit, ask, last, no) => {
    const { g, ana } = await shared();
    withTokens({
      log,
      clock: testClock(TEST_EPOCH),
      passwords: fakePasswords(TEST_EPOCH),
      pwned: fakePwned(''),
    });
    await setTo(bucket(ana, g), limit - 1);
    expect((await ask(ana, g)).status).toBe(last);
    // The first refusal of a join also tells the owner, once a day.
    await ask(ana, g);
    expect(await refusedFor(() => ask(ana, g))).toEqual(no);
  });
});
