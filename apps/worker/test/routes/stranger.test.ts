import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { noteRun } from '../../src/jobs/last-run';
import { ROUTES } from '../../src/routes';
import { ledger } from '../helpers/db';
import { memoryLogger } from '../helpers/fakes';
import { BO, shared, WRONG } from '../helpers/join';
import { call } from '../helpers/request';
import { emptyLedger } from '../helpers/signin';
import { fakePasswords, fakePwned, makeToken, withTokens } from '../helpers/tokens';
import { makeInvite } from '../helpers/world';

afterEach(() => overrideDeps(null));

/** A thousand of everything that people make, jobs that are due and counters. */
async function crowd(): Promise<void> {
  await env.LEDGER.batch(
    [
      `WITH RECURSIVE i (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM i WHERE n < 1000)
      INSERT INTO accounts (id, display_name, created_at, updated_at) SELECT 'a' || n, 'x', 1, 1 FROM i`,
      `INSERT INTO auth_links (issuer, subject, account_id, created_at) SELECT 'x', id, id, 1 FROM accounts`,
      `INSERT INTO devices (id, secret_hash, kind, account_id, session_epoch, created_at, last_seen_at, expires_at)
      SELECT 'd' || id, x'00', 'account', id, 1, 1, 1, 9000000000000 FROM accounts`,
      `INSERT INTO invites (id, secret_hash, created_by, created_at, expires_at)
      SELECT 'i' || id, x'00', id, 1, 9000000000000 FROM accounts`,
      `INSERT INTO groups (id, kind, name, created_at, last_activity_at) SELECT 'g' || id, 'group', 'x', 1, 1 FROM accounts`,
      `INSERT INTO seats (group_id, id, name, last_seq, created_seq, created_op_id, created_at)
      SELECT id, 's', 'x', 1, 1, 'x', 1 FROM groups WHERE id LIKE 'ga%'`,
      `INSERT INTO jobs (id, kind, ref_id, due_at, created_at) SELECT 'alert:' || id, 'alert', id, 1, 1 FROM accounts`,
      `INSERT INTO jobs (id, kind, due_at, created_at) SELECT 'sweep:' || id, 'sweep', 1, 1 FROM accounts`,
      `INSERT INTO counters (bucket, window_start, n, expires_at) SELECT 'c:' || id, 1, 1, 1 FROM accounts`,
    ].map((sql) => env.LEDGER.prepare(sql)),
  );
}

/** The right ids of a phone, a group and an invite, each with a wrong secret. */
async function known(): Promise<{ cookie: string; g: string; invite: object }> {
  const { g, ana } = await shared();
  const account = ana.account ?? '';
  const invite = await makeInvite(account, { group: g, seat: BO });
  const secret = 'A'.repeat(43);
  return { g, cookie: `${ana.device}.${secret}`, invite: { ...invite, secret } };
}

/** What a request of somebody who has nothing sends to each route that asks for no session. */
const requests = async (g: string, invite: object): Promise<Record<string, object | null>> => ({
  '/api/health': null,
  '/api/join/peek': { group: g, secret: WRONG },
  '/api/join': {
    group: g,
    secret: WRONG,
    locale: 'en',
    newSeat: { id: 's000000009', name: 'Eve' },
  },
  '/api/auth/signin': { idToken: await makeToken({ sub: 'nobody' }), locale: 'en' },
  '/api/auth/reset': { email: 'eve@example.com', locale: 'en' },
  '/api/auth/pwned-range': { prefix: 'ABCDE' },
  '/api/auth/passkey/options': {
    purpose: 'signup',
    invite: { ...invite, id: 'owner' },
  },
  // Without the cookie of a ceremony nothing more is asked, whatever the answer holds.
  '/api/auth/passkey/verify': {},
  '/api/invites/check': invite,
  '/api/auth/signup': {
    invite,
    idToken: await makeToken({ sub: 'nobody' }),
    displayName: 'Eve',
    locale: 'en',
  },
  '/api/auth/recovery': { code: 'AAAABBBBCCCCDDDD', locale: 'en' },
});

describe('a request of a stranger', () => {
  it('reads a few rows, however much there is', async () => {
    const costs: Record<string, unknown[]>[] = [];
    for (const fill of [(): Promise<void> => Promise.resolve(), crowd]) {
      await emptyLedger();
      const { g, cookie, invite } = await known();
      await fill();
      await ledger().batch([noteRun(TEST_EPOCH)]);
      const bodies = await requests(g, invite);
      const open = ROUTES.filter(({ auth }) => auth === 'none').map(({ path }) => path);
      expect(Object.keys(bodies).sort()).toEqual(open.sort());
      const log = memoryLogger();
      withTokens({
        log,
        clock: testClock(TEST_EPOCH),
        passwords: fakePasswords('refused'),
        pwned: fakePwned(null),
      });
      // The first request of an isolate also checks the environment.
      await call('/api/health');
      const cost: Record<string, unknown[]> = {};
      for (const [path, body] of Object.entries(bodies)) {
        const before = log.requests.length;
        const method = body === null ? 'GET' : 'POST';
        await call(path, { method, body, cookie });
        const line = log.requests[before];
        cost[path] = [line?.status, line?.code, line?.rr];
      }
      costs.push(cost);
    }
    expect(costs[1]).toEqual(costs[0]);
    for (const [path, [, , rows]] of Object.entries(costs[1] ?? {}))
      expect(rows, path).toBeLessThanOrEqual(10);
  }, 60_000);
});
