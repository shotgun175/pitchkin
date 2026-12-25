import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { DAY_MS } from '../../src/day';
import { noteRun } from '../../src/jobs/last-run';
import { ownerAlertStmt } from '../../src/jobs/thresholds';
import { ledger } from '../helpers/db';
import { HOUR, MINUTE, queue, QUIET, runAt, waiting } from '../helpers/jobs';
import { askJoin, BO, join, run, shared } from '../helpers/join';
import { op } from '../helpers/plan';
import { apply } from '../helpers/apply';
import { SECRET } from '../helpers/plan';
import { fakeSender } from '../helpers/push';
import { call } from '../helpers/request';
import { emptyLedger, rowsOf } from '../helpers/signin';
import { makeAccount, makeDevice } from '../helpers/world';

const ENDPOINT = 'https://web.push.apple.com/owner';
const ID = 'owner_alert:csp:2026-10-15';

beforeEach(async () => {
  await emptyLedger();
  await run("DELETE FROM meta WHERE key = 'vapid_rotated_at'");
});
afterEach(() => overrideDeps(null));

/** The owner with a phone that was seen some days before a time. */
async function owner(days: number, now = QUIET): Promise<string> {
  const account = await makeAccount({ role: 'owner' });
  await run("INSERT INTO meta (key, value) VALUES ('owner_setup_done', ?1)", account);
  await makeDevice({ account, endpoint: ENDPOINT, lastSeenAt: now - days * DAY_MS });
  return account;
}
/** Raises an alert at a time. */
const raise = (
  now = QUIET,
  metric: Parameters<typeof ownerAlertStmt>[0] = 'csp',
): Promise<unknown> => ledger().batch([ownerAlertStmt(metric, now)]);
/** Whether health tells of an open alert, after a run. */
async function isOpen(now = QUIET): Promise<boolean> {
  overrideDeps({ clock: testClock(now) });
  const text = await (await call('/api/health')).text();
  expect(text).not.toContain('csp');
  return (JSON.parse(text) as { alert_open: boolean }).alert_open;
}
/** The state of an alert. */
const stateOf = async (id = ID): Promise<unknown> => {
  const row = (await waiting())[id] as { due_at: number; payload: string } | undefined;
  return row && [row.due_at, (JSON.parse(row.payload) as { s?: string }).s];
};

describe('an alert to the owner', () => {
  it('goes to the phones of the owner alone, by its code, and closes', async () => {
    await owner(6);
    const member = await makeAccount();
    await makeDevice({ account: member, endpoint: 'https://web.push.apple.com/member' });
    await raise();
    await ledger().batch([noteRun(QUIET)]);
    expect(await isOpen()).toBe(true);
    const push = fakeSender();
    expect((await runAt(QUIET, undefined, { push })).outcomes).toEqual(['again']);
    expect(push.sent).toMatchObject([
      { to: { endpoint: ENDPOINT }, body: { v: 1, k: 'owner', m: 'csp' }, urgency: 'high' },
    ]);
    expect(await isOpen()).toBe(false);
    // It stays until the next day, so that the same thing raises no second one.
    expect(await stateOf()).toEqual([TEST_EPOCH + DAY_MS + 10 * MINUTE, 'sent']);
    await raise(QUIET + HOUR);
    await runAt(QUIET + HOUR + 20 * MINUTE, new Map(), { push });
    expect(push.sent).toHaveLength(1);
    await runAt(TEST_EPOCH + DAY_MS + 10 * MINUTE, undefined, { push });
    expect([push.sent.length, await stateOf()]).toEqual([1, undefined]);
  });

  it('stays open when only a phone took it that was not seen for a week', async () => {
    await owner(8);
    await raise();
    const push = fakeSender();
    await runAt(QUIET, undefined, { push });
    expect(push.sent).toHaveLength(1);
    expect(await stateOf()).toEqual([QUIET + HOUR, undefined]);
    expect(await isOpen()).toBe(true);
    await run('UPDATE devices SET last_seen_at = ?1', QUIET + HOUR);
    await runAt(QUIET + HOUR, undefined, { push });
    expect(await stateOf()).toEqual([TEST_EPOCH + DAY_MS + 10 * MINUTE, 'sent']);
  });

  it('reaches the phone in use first when many older ones are out of use', async () => {
    const account = await owner(30);
    for (let i = 0; i < 9; i += 1)
      await makeDevice({ account, endpoint: `${ENDPOINT}${i}`, lastSeenAt: QUIET - 20 * DAY_MS });
    await run('UPDATE devices SET created_at = rowid');
    await run(
      'UPDATE devices SET last_seen_at = ?2 WHERE push_endpoint = ?1',
      `${ENDPOINT}8`,
      QUIET - DAY_MS,
    );
    await raise();
    const push = fakeSender();
    await runAt(QUIET, undefined, { push });
    expect(push.sent.map(({ to }) => to.endpoint)).toContain(`${ENDPOINT}8`);
    expect((await stateOf()) as unknown[]).toContain('sent');
  });

  it('waits as long as a push service asks', async () => {
    await owner(0);
    await raise();
    const push = fakeSender(() => ({ status: 429, retryAfter: 7_200 }));
    await runAt(QUIET, undefined, { push });
    expect(await stateOf()).toEqual([QUIET + 2 * HOUR, undefined]);
  });

  it('drops an address that a new key made useless', async () => {
    await owner(0);
    await run(
      "INSERT INTO meta (key, value) VALUES ('vapid_rotated_at', ?1)",
      String(QUIET - DAY_MS),
    );
    await raise();
    await runAt(QUIET, undefined, { push: fakeSender(() => 403) });
    expect(await rowsOf('devices')).toMatchObject([{ push_endpoint: null }]);
  });

  it('about two things is two messages on a phone that is off', async () => {
    await owner(0);
    await raise();
    await raise(QUIET, 'joins');
    const push = fakeSender();
    await runAt(QUIET, undefined, { push });
    expect(new Set(push.sent.map(({ topic }) => topic)).size).toBe(2);
  });

  it.each([['no owner yet', false] as const, ['a phone that nothing reaches', true] as const])(
    'stays open for 6 hours with %s, and then closes as late',
    async (_, phone) => {
      if (phone) await owner(0);
      await raise();
      const push = fakeSender(() => 410);
      for (let hour = 0; hour < 6; hour += 1) {
        await runAt(QUIET + hour * HOUR, undefined, { push });
        expect(await stateOf()).toEqual([QUIET + (hour + 1) * HOUR, undefined]);
        expect(await isOpen(QUIET + hour * HOUR)).toBe(true);
      }
      await runAt(QUIET + 6 * HOUR, undefined, { push });
      expect(await stateOf()).toEqual([TEST_EPOCH + DAY_MS + 10 * MINUTE, 'late']);
      expect(await isOpen()).toBe(false);
    },
  );

  it('is one a day for each metric', async () => {
    await raise();
    const first = await rowsOf('jobs');
    await raise(QUIET + HOUR);
    expect(await rowsOf('jobs')).toEqual(first);
    await raise(QUIET, 'joins');
    await raise(QUIET + DAY_MS);
    expect(Object.keys(await waiting()).sort()).toEqual([
      ID,
      'owner_alert:csp:2026-10-16',
      'owner_alert:joins:2026-10-15',
    ]);
  });

  it('that went out right after midnight does not go out again that day', async () => {
    await owner(0);
    const at = TEST_EPOCH + 3 * MINUTE;
    await raise(at);
    const push = fakeSender();
    await runAt(at, undefined, { push });
    await runAt(TEST_EPOCH + 10 * MINUTE, undefined, { push });
    await raise(at + HOUR);
    await runAt(at + HOUR + 20 * MINUTE, new Map(), { push });
    expect(push.sent).toHaveLength(1);
    expect(await stateOf()).toEqual([TEST_EPOCH + DAY_MS + 10 * MINUTE, 'sent']);
  });

  it('shows as open among many that are closed', async () => {
    const closed = Array.from({ length: 25 }, (_, i) => ({
      id: `owner_alert:${String(i).padStart(2, '0')}:2026-10-15`,
      kind: 'owner_alert',
      payload: { m: 'csp', at: 1, s: 'sent' },
    }));
    // What sorts right before and right after the alerts is none.
    await queue(...closed, { id: 'owner_alert', kind: 'x' }, { id: 'owner_alert;', kind: 'x' });
    await ledger().batch([noteRun(QUIET)]);
    expect(await isOpen()).toBe(false);
    await queue({
      id: 'owner_alert:zz:2026-10-15',
      kind: 'owner_alert',
      payload: { m: 'csp', at: 1 },
    });
    await ledger().batch([noteRun(QUIET)]);
    expect(await isOpen()).toBe(true);
  });
});

describe('a join that alerts the owner', () => {
  const alerts = async (): Promise<string[]> =>
    Object.keys(await waiting()).filter((id) => id.startsWith('owner_alert:'));

  it('is the 31st of a day in a group, once', async () => {
    overrideDeps({ clock: testClock(QUIET) });
    const { g } = await shared();
    await join(g, { seat: BO });
    await run('UPDATE counters SET n = 29 WHERE bucket = ?1', `join:${g}:0`);
    await join(g, { seat: BO });
    expect(await alerts()).toEqual([]);
    for (let i = 0; i < 2; i += 1) expect((await askJoin(g, { seat: BO })).status).toBe(429);
    expect(await alerts()).toEqual(['owner_alert:join_cap:2026-10-15']);
  });

  it('is the 6th phone in a day that was never there, after a reset of the link', async () => {
    overrideDeps({ clock: testClock(QUIET) });
    const { g, ana } = await shared();
    const next = 'B'.repeat(22);
    await apply(ana, [op('link.reset', { g, link: { from: SECRET, to: next } })]);
    for (let i = 0; i < 5; i += 1) await join(g, { seat: BO, secret: next });
    expect(await alerts()).toEqual([]);
    await join(g, { seat: BO, secret: next });
    expect(await alerts()).toEqual(['owner_alert:join_after_reset:2026-10-15']);
    await join(g, { seat: BO, secret: next });
    expect(await alerts()).toHaveLength(1);
  });
});
