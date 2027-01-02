import { env } from 'cloudflare:workers';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sealChallenge } from '../../src/auth/challenge-cookie';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps, settled } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { noteRun } from '../../src/jobs/last-run';
import type { OwnerMetric } from '../../src/jobs/thresholds';
import { flushUsage, Usage, type Metric } from '../../src/mw/usage';
import { toB64url } from '../../src/ports/b64';
import { d1Db } from '../../src/ports/db';
import { person } from '../helpers/apply';
import { Authenticator, storePasskey } from '../helpers/authenticator';
import { ledger } from '../helpers/db';
import { memoryLogger } from '../helpers/fakes';
import { HOUR, MINUTE, queue, QUIET, runAt, waiting } from '../helpers/jobs';
import { askJoin, newId, WRONG } from '../helpers/join';
import { call } from '../helpers/request';
import { emptyLedger, post, rowsOf, withDb } from '../helpers/signin';
import { sync } from '../helpers/sync';
import { withTokens } from '../helpers/tokens';
import { makeAccount } from '../helpers/world';

const TODAY = '2026-10-15';
const YESTERDAY = '2026-10-14';
/** In the middle of the day, when nothing of the day before is looked at and nothing is seeded. */
const NOON = TEST_EPOCH + 12 * HOUR + 30 * MINUTE;

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.batch([
    env.LEDGER.prepare('DELETE FROM usage_daily'),
    env.LEDGER.prepare("DELETE FROM meta WHERE key IN ('deployed_at', 'last_run')"),
  ]);
});
afterEach(() => overrideDeps(null));

/** Stores totals of a day. */
const totals = (counts: Record<string, number>, day = TODAY): Promise<unknown> =>
  env.LEDGER.batch(
    Object.entries(counts).map(([metric, value]) =>
      env.LEDGER.prepare('INSERT INTO usage_daily (day, metric, value) VALUES (?1, ?2, ?3)').bind(
        day,
        metric,
        value,
      ),
    ),
  );
/** Runs the hourly look at the limits and gives the alerts there are. */
async function look(now = NOON, parts: Parameters<typeof runAt>[2] = {}): Promise<string[]> {
  await queue({ id: 'sweep:alerts', kind: 'sweep', due_at: now });
  const { outcomes } = await runAt(now, undefined, parts);
  expect(outcomes).toEqual(['again']);
  const jobs = await waiting();
  expect(jobs['sweep:alerts']).toMatchObject({
    due_at: now - (now % HOUR) + HOUR + 5 * MINUTE,
    payload: null,
  });
  await env.LEDGER.prepare("DELETE FROM jobs WHERE id = 'sweep:alerts'").run();
  return Object.keys(jobs)
    .filter((id) => id !== 'sweep:alerts')
    .map((id) => id.replace('owner_alert:', '').replace(`:${TODAY}`, ''));
}

describe('a limit of the day', () => {
  it.each<[OwnerMetric, Metric, number]>([
    ['requests', 'requests', 50_000],
    ['d1_rows_read', 'd1_rows_read', 2_500_000],
    ['d1_rows_written', 'd1_rows_written', 50_000],
    ['neurons', 'neurons', 5_000],
    ['push_auth_errors', 'push_auth_errors', 5],
    ['joins', 'join', 30],
    ['join_fail', 'join_fail', 20],
    ['recovery_fail', 'recovery_fail', 20],
    ['signin_fail', 'signin_fail', 20],
    ['wa_counter_regression', 'wa_counter_regression', 0],
    ['bad_origin', 'bad_origin', 50],
    ['csp', 'csp', 20],
  ])('%s alerts above its number and not at it', async (alert, metric, limit) => {
    // The run stores the rows it read itself and compares them once more, so that count has some to spare.
    await totals({ [metric]: metric === 'd1_rows_read' ? limit - 1_000 : limit });
    expect(await look()).toEqual([]);
    await env.LEDGER.prepare('UPDATE usage_daily SET value = ?1 WHERE metric = ?2')
      .bind(limit + 1, metric)
      .run();
    expect(await look()).toEqual([alert]);
  });

  it('is of today: what was yesterday raises nothing at noon', async () => {
    await totals({ join_fail: 500 }, YESTERDAY);
    expect(await look()).toEqual([]);
  });

  it('is looked at once more after midnight, for the last hour of the day before', async () => {
    await totals({ join_fail: 21 }, YESTERDAY);
    const at = TEST_EPOCH + 5 * MINUTE;
    // The other jobs of this minute are there already.
    const others = ['sweep:counters', 'analytics:hourly', 'sweep:devices', 'sweep:invites'];
    await queue(...[...others, 'sweep:retention'].map((id) => ({ id, kind: 'x', due_at: 9e12 })));
    const raised = (await look(at)).filter((id) => id.includes('join_fail'));
    expect(raised).toEqual([`join_fail:${YESTERDAY}`]);
    expect((await waiting())[`owner_alert:join_fail:${YESTERDAY}`]).toMatchObject({
      due_at: TEST_EPOCH - 1,
    });
  });

  it('is for joins 3 times the mean of the last 7 days, when that is more', async () => {
    await totals({ join: 140 }, YESTERDAY);
    await totals({ join: 70 }, '2026-10-08');
    // This one is too long ago.
    await totals({ join: 9_000 }, '2026-10-07');
    await totals({ join: 90 });
    expect(await look()).toEqual([]);
    await env.LEDGER.prepare('UPDATE usage_daily SET value = 91 WHERE day = ?1').bind(TODAY).run();
    expect(await look()).toEqual(['joins']);
  });

  it('is 0 for the content policy in the 24 hours after a deploy', async () => {
    await totals({ csp: 1 });
    const deployed = (at: number): Promise<unknown> =>
      env.LEDGER.prepare("INSERT OR REPLACE INTO meta VALUES ('deployed_at', ?1)")
        .bind(String(at))
        .run();
    await deployed(NOON - 24 * HOUR);
    expect(await look()).toEqual([]);
    await deployed(NOON - 24 * HOUR + 1);
    expect(await look()).toEqual(['csp']);
  });

  it('is 300 MB for the ledger', async () => {
    const sized = (sizeAfter: number): ReturnType<typeof withDb> => {
      const inner = d1Db(env.LEDGER);
      return withDb({
        ...inner,
        run: async (sql, ...params) => ({ ...(await inner.run(sql, ...params)), sizeAfter }),
        batch: async (stmts) => (await inner.batch(stmts)).map((r) => ({ ...r, sizeAfter })),
      });
    };
    expect(await look(NOON, sized(300_000_000))).toEqual([]);
    expect(await look(NOON, sized(300_000_001))).toEqual(['ledger_size']);
  });

  it('is 15 minutes for a job that waits', async () => {
    // So many are due that this run leaves one behind.
    const ids = Array.from({ length: 7 }, (_, i) => i);
    await queue(...ids.map((i) => ({ id: `notify:${i}`, kind: 'x', due_at: NOON - 15 * MINUTE })));
    const push = env.LEDGER.prepare('UPDATE jobs SET due_at = ?1 WHERE kind = ?2');
    const alone = async (due: number): Promise<string[]> => {
      await env.LEDGER.prepare("DELETE FROM jobs WHERE id NOT IN ('notify:0')").run();
      await push.bind(due, 'x').run();
      // It is taken by another run, which has not ended.
      await env.LEDGER.prepare('UPDATE jobs SET locked_until = ?1')
        .bind(NOON + 1)
        .run();
      // It is told by what the run before left.
      await ledger().batch([noteRun(NOON)]);
      return (await look()).filter((id) => !id.startsWith('notify:'));
    };
    expect(await alone(NOON - 15 * MINUTE)).toEqual([]);
    expect(await alone(NOON - 15 * MINUTE - 1)).toEqual(['job_lag']);
    // Groups are erased one after the other, so many of them wait for hours, which is no fault.
    await env.LEDGER.prepare('DELETE FROM jobs').run();
    await queue({ id: 'purge_group:g', kind: 'purge_group', due_at: 5 });
    await queue({ id: 'purge_group:h', kind: 'purge_group', due_at: 6 });
    await queue({ id: 'sweep:alerts', kind: 'sweep', due_at: NOON });
    await ledger().batch([noteRun(NOON)]);
    expect((await runAt(NOON)).outcomes).toHaveLength(2);
    expect(Object.keys(await waiting())).not.toContain(`owner_alert:job_lag:${TODAY}`);
  });

  it('is not the time without runs before the first run after it, as when the Worker was frozen', async () => {
    const frozen = { env: { ...parseConfig(env), maintenance: true } };
    // A job waits for 10 minutes when the freeze begins, and is still there when it ends.
    await queue({ id: 'notify:0', kind: 'x', due_at: NOON - 10 * MINUTE });
    await env.LEDGER.prepare('UPDATE jobs SET locked_until = ?1')
      .bind(NOON + 2 * HOUR)
      .run();
    await runAt(NOON);
    for (let minute = 1; minute < 40; minute += 1)
      expect((await runAt(NOON + minute * MINUTE, undefined, frozen)).jobs).toEqual([]);
    const after = (await look(NOON + 40 * MINUTE)).filter((id) => !id.startsWith('notify:'));
    expect(after).toEqual([]);
    // Runs that go on, and still leave the job where it is, are what the alert is for.
    expect(await look(NOON + 41 * MINUTE)).toContain('job_lag');
  });

  it.each([
    [5, ['job_lag']],
    [7, ['job_lag']],
    [8, []],
    [21, []],
  ])(
    'counts what a run left %i minutes ago, when runs go on, and not after a gap',
    async (ago, raised) => {
      await queue({ id: 'notify:0', kind: 'x', due_at: NOON - HOUR });
      await env.LEDGER.prepare('UPDATE jobs SET locked_until = ?1')
        .bind(NOON + 1)
        .run();
      await ledger().batch([noteRun(NOON - ago * MINUTE)]);
      expect((await look()).filter((id) => !id.startsWith('notify:'))).toEqual(raised);
    },
  );

  it('raises each metric that passed, and each once a day', async () => {
    await totals({ join_fail: 21, recovery_fail: 21, requests: 50_001 });
    const raised = ['join_fail', 'recovery_fail', 'requests'];
    expect((await look()).sort()).toEqual(raised);
    const before = await waiting();
    await env.LEDGER.prepare('UPDATE jobs SET due_at = 9000000000000').run();
    expect((await look()).sort()).toEqual(raised);
    expect(Object.keys(await waiting())).toEqual(Object.keys(before));
  });
});

describe('what really happens', () => {
  /** Lets something happen some times, stores what was counted and looks at the limits. */
  async function after(times: number, work: (i: number) => Promise<unknown>): Promise<string[]> {
    const usage = new Usage();
    withTokens({ usage, log: memoryLogger(), clock: testClock(NOON) });
    for (let i = 0; i < times; i += 1) await work(i);
    await flushUsage({ db: new CountingDb(ledger()), usage }, NOON);
    return look();
  }
  /** The same with nothing but the requests: whatever an isolate did not store by itself is lost. */
  async function alone(times: number, work: (i: number) => Promise<unknown>): Promise<string[]> {
    const clock = testClock(NOON - times * 61_000);
    withTokens({ usage: new Usage(), log: memoryLogger(), clock });
    for (let i = 0; i < times; i += 1) {
      await work(i);
      await settled();
      clock.advance(61_000);
    }
    return look();
  }

  it('21 joins by a wrong link', async () => {
    const body = { secret: WRONG, seat: 's000000001' };
    expect(await alone(21, () => askJoin(newId(), body))).toEqual(['join_fail']);
  });

  it('21 wrong recovery codes', async () => {
    const wrong = (): Promise<Response> =>
      post('/api/auth/recovery', { code: '0000-0000-0000-0000', locale: 'en' });
    expect(await alone(21, wrong)).toEqual(['recovery_fail']);
  });

  it('51 requests from another origin', async () => {
    const headers = { origin: 'https://evil.example' };
    const evil = (): Promise<Response> => call('/api/sync', { method: 'POST', body: {}, headers });
    expect(await after(51, evil)).toEqual(['bad_origin']);
  });

  it('21 violations of the content policy that a phone tells of', async () => {
    const who = await person();
    const one = (): Promise<unknown> =>
      sync(who, { diag: { csp: 21, dirs: { 'script-src': 21 }, sums: 0 } });
    expect(await after(1, one)).toEqual(['csp']);
  });

  it('a passkey whose count goes back', async () => {
    const phone = await Authenticator.create();
    await storePasskey(await makeAccount(), phone);
    const signIn = async (count: number): Promise<number> => {
      const c = toB64url(seededRng(count).fill(new Uint8Array(32)));
      const line = await sealChallenge(
        parseConfig(env),
        { c, p: 'signin', d: null, a: null, i: null },
        NOON,
      );
      const response = await phone.signIn({ challenge: c, count });
      const answer = await call('/api/auth/passkey/verify', {
        method: 'POST',
        body: { purpose: 'signin', response, locale: 'en' },
        headers: { cookie: `pk_c=${line.slice(5).split(';')[0] ?? ''}` },
      });
      return answer.status;
    };
    const seen: number[] = [];
    withTokens({ usage: new Usage(), log: memoryLogger(), clock: testClock(NOON) });
    seen.push(await signIn(5), await signIn(4));
    await settled();
    expect(seen).toEqual([200, 401]);
    // The owner is told by the refusal itself, not by the next look at the counts.
    const id = `owner_alert:wa_counter_regression:${TODAY}`;
    expect((await waiting())[id]).toMatchObject({ due_at: NOON });
    expect(await rowsOf('usage_daily')).toContainEqual(
      expect.objectContaining({ metric: 'wa_counter_regression', value: 1 }),
    );
  });

  it('half of the rows of a day, told as soon as an isolate stores what it read', async () => {
    const usage = new Usage();
    const deps = { db: new CountingDb(ledger()), usage };
    usage.add('d1_rows_read', 2_500_000);
    await flushUsage(deps, QUIET);
    expect(await waiting()).toEqual({});
    usage.add('d1_rows_read', 1);
    await flushUsage(deps, QUIET);
    expect(Object.keys(await waiting())).toEqual([`owner_alert:d1_rows_read:${TODAY}`]);
  });
});
