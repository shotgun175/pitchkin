import { env } from 'cloudflare:workers';
import { CSP_DIRECTIVES } from '@pitchkin/engine';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sealChallenge } from '../../src/auth/challenge-cookie';
import { overrideDeps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { JOBS } from '../../src/jobs/registry';
import type { Metric } from '../../src/mw/usage';
import { toB64url } from '../../src/ports/b64';
import { apply } from '../helpers/apply';
import { Authenticator, storePasskey } from '../helpers/authenticator';
import { keepingUsage, memoryLogger } from '../helpers/fakes';
import { fakeJob, jobsOf, queue, QUIET, runAt } from '../helpers/jobs';
import { ANA, askJoin, BO, join, newId, run, shared, WRONG } from '../helpers/join';
import { bill, creates, op, puts, SECRET } from '../helpers/plan';
import { OVER } from '../helpers/purge';
import { fakeSender } from '../helpers/push';
import { call, problemOf } from '../helpers/request';
import { emptyLedger, post as postTo } from '../helpers/signin';
import { send, sync } from '../helpers/sync';
import { makeToken, withTokens } from '../helpers/tokens';
import { makeAccount, makeDevice, makeInvite } from '../helpers/world';

let log = memoryLogger();
let usage = keepingUsage();

beforeEach(async () => {
  await emptyLedger();
  await run('DELETE FROM usage_daily');
  [log, usage] = [memoryLogger(), keepingUsage()];
  withTokens({ log, usage, clock: testClock(TEST_EPOCH) });
});
afterEach(() => overrideDeps(null));

type Built = Exclude<Metric, (typeof NOT_BUILT)[number]>;
/** Counted by parts of the app that are not there yet. */
const NOT_BUILT = ['scans', 'neurons', 'receipt_bytes'] as const satisfies readonly Metric[];

/** Forgets what the preparation counted. */
const start = (): void => {
  usage.take();
  log.requests.splice(0);
};
/** What was counted of a metric, by this isolate and in the ledger, where a run with jobs puts it. */
async function countOf(metric: Metric): Promise<number> {
  const { results } = await run('SELECT value FROM usage_daily WHERE metric = ?1', metric);
  return (usage.take()[metric] ?? 0) + Number(results[0]?.['value'] ?? 0);
}
/** Sends an alert to the only phone of an account, whose push service answers with a status. */
async function sendsTo(status: number, attempts = 0): Promise<void> {
  const account = await makeAccount();
  await makeDevice({ account, endpoint: 'https://web.push.apple.com/x', lastSeenAt: QUIET });
  const payload = { e: 'device.signin', l: 'Safari on iPhone' };
  await queue({ id: `alert:${account}:1`, kind: 'alert', ref_id: account, payload, attempts });
  await runAt(QUIET, JOBS, { usage, push: fakeSender(() => status) });
}
/** One change by a phone, and what its line in the log says. */
async function oneChange(): Promise<(typeof log.requests)[number]> {
  const { g, ana } = await shared();
  start();
  const e = newId();
  const results = await send(ana, [puts(e, 0, bill(e, [ANA, BO]), { g })]);
  expect(results).toMatchObject([{ status: 200 }]);
  return log.requests[0] as (typeof log.requests)[number];
}
/** Signs in with a passkey whose count went back. */
async function countWentBack(): Promise<void> {
  const [account, key, challenge] = [
    await makeAccount(),
    await Authenticator.create(),
    toB64url(new Uint8Array(32)),
  ];
  await storePasskey(account, key, 5);
  start();
  const about = { c: challenge, p: 'signin', d: null, a: null, i: null } as const;
  const line = await sealChallenge(parseConfig(env), about, TEST_EPOCH);
  const response = await call('/api/auth/passkey/verify', {
    method: 'POST',
    body: { purpose: 'signin', response: await key.signIn({ challenge, count: 1 }), locale: 'en' },
    headers: { cookie: line.split(';')[0] ?? '' },
  });
  expect(await problemOf(response)).toEqual([401, 'passkey_invalid']);
}
/** Has a phone tell of something its browser refused, or of a group that does not add up. */
async function tells(diag: {
  csp?: number;
  sums?: number;
  dirs?: Record<string, number>;
}): Promise<void> {
  const { ana } = await shared();
  start();
  await sync(ana, { diag: { csp: 0, sums: 0, dirs: {}, ...diag } });
}

/** How each metric gets its number, through a real request or a real run, and the number. */
const RAISE: Record<Exclude<Built, `csp:${string}`>, () => Promise<unknown>> = {
  requests: async () => {
    start();
    await call('/api/health');
    return 1;
  },
  d1_queries: async () => (await oneChange()).q,
  d1_rows_read: async () => (await oneChange()).rr,
  d1_rows_written: async () => (await oneChange()).rw,
  ops: async () => (await oneChange()) && 1,
  groups: async () => {
    const { ana } = await shared();
    start();
    await send(ana, [{ ...creates(newId()), id: newId() }]);
    return 1;
  },
  accounts: async () => {
    const invite = await makeInvite(await makeAccount());
    const body = { invite, idToken: await makeToken(), displayName: 'Cy', locale: 'en' };
    expect((await postTo('/api/auth/signup', body)).status).toBe(200);
    return 1;
  },
  push_sent: async () => (await sendsTo(201), 1),
  push_auth_errors: async () => (await sendsTo(403), 1),
  push_lost: async () => (await sendsTo(413), 1),
  purge_rows: async () => {
    const { g, ana } = await shared();
    await apply(ana, [op('group.delete', { g, b: 1 })]);
    start();
    await runAt(OVER, JOBS, { usage });
    await runAt(OVER + 60_000, JOBS, { usage });
    // Four names and seven ops.
    return 11;
  },
  job_failed: async () => {
    await queue({ id: 'x', kind: 'x' });
    await runAt(QUIET, jobsOf(fakeJob('x', { r: 'final', code: 'job_threw' })), { usage });
    return 1;
  },
  join: async () => (await join((await shared()).g, { seat: BO }), 1),
  join_fail: async () => (await askJoin((await shared()).g, { seat: BO, secret: WRONG }), 1),
  join_cap: async () => {
    const { g } = await shared();
    for (let i = 0; i < 31; i += 1) await askJoin(g, { seat: BO });
    return 1;
  },
  join_after_reset: async () => {
    const [{ g, ana }, next] = [await shared(), 'B'.repeat(22)];
    await apply(ana, [op('link.reset', { g, link: { from: SECRET, to: next } })]);
    for (let i = 0; i < 6; i += 1) await join(g, { seat: BO, secret: next });
    return 1;
  },
  signin_fail: async () => {
    await postTo('/api/auth/signin', { idToken: 'x.y.z', locale: 'en' });
    return 1;
  },
  recovery_fail: async () => {
    await postTo('/api/auth/recovery', { code: 'A'.repeat(16), locale: 'en' });
    return 1;
  },
  bad_origin: async () => {
    const headers = { origin: 'https://evil.example' };
    await call('/api/sync', { method: 'POST', body: {}, headers });
    return 1;
  },
  csp: async () => (await tells({ csp: 7 }), 7),
  sums_off: async () => (await tells({ sums: 2 }), 2),
  wa_counter_regression: async () => (await countWentBack(), 1),
};

const SOURCES = import.meta.glob('../../src/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('a count of the day', () => {
  it.each(Object.entries(RAISE))('of %s goes up by what happened', async (metric, raise) => {
    const n = await raise();
    expect(n).toBeGreaterThan(0);
    expect(await countOf(metric as Metric)).toBe(n);
  });

  it.each(CSP_DIRECTIVES)('of csp:%s goes up by what a phone tells', async (directive) => {
    await tells({ dirs: { [directive]: 3 } });
    expect(await countOf(`csp:${directive}`)).toBe(3);
  });

  it('of scans, neurons and receipts is raised by nothing yet, or it belongs in the table', () => {
    const code = Object.values(SOURCES).join('\n');
    // The search finds the ones that are there.
    expect(code).toMatch(/count\('join_fail'/);
    for (const metric of NOT_BUILT)
      expect(code).not.toMatch(new RegExp(`(count|add)\\(\\s*'${metric}'`));
  });
});
