import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { fakeSender } from '../helpers/push';
import { HOUR, MINUTE, queue, QUIET, runAt, waiting, type Queued } from '../helpers/jobs';
import { emptyLedger, rowsOf } from '../helpers/signin';
import { makeAccount, makeDevice, type DeviceOptions } from '../helpers/world';

const APPLE = 'https://web.push.apple.com/';
const GOOGLE = 'https://fcm.googleapis.com/';

let account = '';
beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.prepare("DELETE FROM meta WHERE key = 'vapid_rotated_at'").run();
  account = await makeAccount();
});
afterEach(() => overrideDeps(null));

/** A device of the account with a subscription at an address. */
const phone = async (path: string, o: DeviceOptions = {}): Promise<string> =>
  (await makeDevice({ account, endpoint: `${APPLE}${path}`, ...o })).id;

/** The event of a sign-in of a device, and the alert about it. */
async function signedIn(device: string | null, payload: object = {}): Promise<Queued> {
  await env.LEDGER.prepare(
    "INSERT INTO account_events (account_id, seq, kind, device_id, payload, created_at) VALUES (?1, 3, 'device.signin', ?2, '{}', ?3)",
  )
    .bind(account, device, TEST_EPOCH)
    .run();
  const id = `alert:${account}:3`;
  const about = { e: 'device.signin', l: 'Safari on iPhone', ...payload };
  await queue({ id, kind: 'alert', ref_id: account, payload: about });
  return { id, kind: 'alert' };
}
/** The addresses something was sent to, in order of their names. */
const toWhom = ({ sent }: ReturnType<typeof fakeSender>): string[] =>
  sent.map(({ to }) => to.endpoint.replace(APPLE, '')).sort();
/** The payload of the one job there is. */
const payloadNow = async (): Promise<string> => String((await rowsOf('jobs'))[0]?.['payload']);

describe('the alert about an account', () => {
  it('goes to every live device but the one that acted, and its job is over', async () => {
    const other = await makeAccount();
    await signedIn(await phone('acted'));
    await phone('one');
    await phone('two');
    await phone('revoked', { revokedAt: 5 });
    await phone('expired', { expiresAt: QUIET });
    await phone('old-epoch', { epoch: 0 });
    await makeDevice({ account });
    await makeDevice({ account: other, endpoint: `${APPLE}stranger` });
    await makeDevice({ endpoint: `${APPLE}guest` });
    const push = fakeSender();
    const line = await runAt(QUIET, undefined, { push });
    expect(toWhom(push)).toEqual(['one', 'two']);
    expect(push.sent[0]).toMatchObject({
      body: { v: 1, k: 'security', e: 'device.signin', l: 'Safari on iPhone' },
      bytes: 512,
      ttl: 86_400,
      urgency: 'normal',
    });
    expect(line).toMatchObject({ jobs: ['alert'], outcomes: ['done'], pushes: 2, ext: 2 });
    expect(await waiting()).toEqual({});
    expect(await rowsOf('usage_daily')).toContainEqual({
      day: '2026-10-15',
      metric: 'push_sent',
      value: expect.any(Number) as number,
    });
  });

  it('tells nobody when the account was deactivated', async () => {
    await signedIn(null);
    await phone('one');
    await env.LEDGER.prepare("UPDATE accounts SET status = 'deactivated'").run();
    const push = fakeSender();
    expect((await runAt(QUIET, undefined, { push })).outcomes).toEqual(['done']);
    expect(push.sent).toEqual([]);
  });

  it('goes to copied subscriptions once, although the devices have lost them', async () => {
    const lost = await makeDevice({ account, epoch: 0 });
    const keys = { p256dh: 'key', auth: 'auth' };
    await signedIn(null, { subs: [{ endpoint: `${APPLE}copied`, keys }] });
    await phone('live');
    const push = fakeSender();
    expect((await runAt(QUIET, undefined, { push })).outcomes).toEqual(['done']);
    expect(push.sent.map(({ to }) => to)).toEqual([{ endpoint: `${APPLE}copied`, ...keys }]);
    expect(await waiting()).toEqual({});
    expect(await rowsOf('devices')).toContainEqual(
      expect.objectContaining({ id: lost.id, push_endpoint: null, push_failures: 0 }),
    );
  });

  it('sends nothing for a copy of no subscription', async () => {
    await signedIn(null, { subs: [] });
    await phone('live');
    const push = fakeSender();
    expect((await runAt(QUIET, undefined, { push })).outcomes).toEqual(['done']);
    expect(push.sent).toEqual([]);
  });

  it('takes 3 runs for 12 devices at 5 a run, and holds no address meanwhile', async () => {
    await signedIn(null);
    for (let i = 0; i < 12; i += 1) await phone(`${i}`);
    const push = fakeSender();
    const sent: number[] = [];
    for (let i = 0; i < 9 && Object.keys(await waiting()).length > 0; i += 1) {
      await runAt(QUIET + i * MINUTE, undefined, { push });
      sent.push(push.sent.length);
      expect(JSON.stringify(await rowsOf('jobs'))).not.toContain(APPLE);
    }
    expect(sent).toEqual([5, 10, 12]);
    expect(new Set(toWhom(push)).size).toBe(12);
  });

  it('skips a device that was signed out between two runs', async () => {
    await signedIn(null);
    for (let i = 0; i < 7; i += 1) await phone(`${i}`);
    const push = fakeSender();
    await runAt(QUIET, undefined, { push });
    await env.LEDGER.prepare('UPDATE devices SET revoked_at = 5').run();
    expect((await runAt(QUIET + MINUTE, undefined, { push })).outcomes).toEqual(['done']);
    expect(push.sent).toHaveLength(5);
  });

  it('tries a phone again that could not be reached, until its subscription is given up', async () => {
    await signedIn(null);
    const id = await phone('one');
    const push = fakeSender(() => 500);
    let runs = 0;
    for (; runs < 9 && Object.keys(await waiting()).length > 0; runs += 1)
      await runAt(QUIET + runs * MINUTE, undefined, { push });
    // The run after the fifth failure finds no subscription any more.
    expect([push.sent.length, runs]).toEqual([5, 6]);
    expect(await rowsOf('devices')).toMatchObject([{ id, push_endpoint: null }]);
  });

  it('waits as long as a service asks, and not for the others', async () => {
    await signedIn(null);
    await phone('slow');
    for (let i = 0; i < 5; i += 1)
      await phone('', { endpoint: `${GOOGLE}${i}`, lastSeenAt: TEST_EPOCH - 1 - i });
    const answers = { status: 429, retryAfter: 600 };
    const push = fakeSender(({ endpoint }) => (endpoint.startsWith(APPLE) ? answers : 201));
    await runAt(QUIET, undefined, { push });
    expect(push.sent).toHaveLength(5);
    // One of Google's was too many for the run and goes a minute later.
    expect(await rowsOf('jobs')).toMatchObject([{ due_at: QUIET + MINUTE }]);
    await runAt(QUIET + MINUTE, undefined, { push });
    expect(push.sent.slice(5).map(({ to }) => to.endpoint)).toEqual([`${GOOGLE}4`]);
    expect(await rowsOf('jobs')).toMatchObject([{ due_at: QUIET + 10 * MINUTE }]);
    await runAt(QUIET + 10 * MINUTE, undefined, { push });
    expect(push.sent).toHaveLength(7);
    expect(await rowsOf('devices')).toContainEqual(expect.objectContaining({ push_failures: 1 }));
  });

  it('stops for a service in the whole run, whichever job was told to wait', async () => {
    const push = fakeSender(() => ({ status: 429, retryAfter: null }));
    const keys = { p256dh: 'key', auth: 'auth' };
    await queue(
      ...['a', 'b'].map((n, i) => ({
        id: `alert:${n}:1`,
        kind: 'alert',
        due_at: i,
        ref_id: n,
        payload: { e: 'code.used', l: 'x', subs: [{ endpoint: `${APPLE}${n}`, keys }] },
      })),
    );
    expect((await runAt(QUIET, undefined, { push })).outcomes).toEqual(['again', 'again']);
    expect(push.sent).toHaveLength(1);
  });

  it('drops a subscription that a new key made useless, and else counts the refusal', async () => {
    await signedIn(null);
    await phone('one');
    const push = fakeSender(() => 403);
    await runAt(QUIET, undefined, { push });
    expect(await rowsOf('devices')).toMatchObject([{ push_endpoint: `${APPLE}one` }]);
    expect(await rowsOf('usage_daily')).toContainEqual(
      expect.objectContaining({ metric: 'push_auth_errors', value: 1 }),
    );
    await env.LEDGER.prepare("INSERT INTO meta VALUES ('vapid_rotated_at', ?1)")
      .bind(String(QUIET - 24 * HOUR))
      .run();
    await queue({
      id: `alert:${account}:4`,
      kind: 'alert',
      ref_id: account,
      payload: { e: 'device.signin', l: 'x' },
    });
    await runAt(QUIET, undefined, { push });
    expect(await rowsOf('devices')).toMatchObject([{ push_endpoint: null }]);
  });

  it('logs by a code that a message was refused for what it was', async () => {
    await signedIn(null);
    await phone('one');
    const { log, outcomes } = await runAt(QUIET, undefined, { push: fakeSender(() => 413) });
    expect(outcomes).toEqual(['done']);
    expect(log.errors).toEqual([{ rid: '', name: 'PushError', code: 'push_refused' }]);
  });
});

describe('the addresses in an alert', () => {
  const keys = { p256dh: 'key', auth: 'auth' };
  const subs = [
    { endpoint: `${APPLE}copied`, keys },
    { endpoint: `${GOOGLE}copied`, keys },
  ];

  it('leave with the job when it is done', async () => {
    await signedIn(null, { subs });
    await runAt(QUIET, undefined, { push: fakeSender(() => 404) });
    expect(await rowsOf('jobs')).toEqual([]);
  });

  it('leave one by one as they are served, and after 5 tries at the latest', async () => {
    await signedIn(null, { subs });
    const push = fakeSender(({ endpoint }) => (endpoint.startsWith(APPLE) ? 201 : 503));
    for (let i = 0; i < 4; i += 1) {
      expect((await runAt(QUIET + i * MINUTE, undefined, { push })).outcomes).toEqual(['again']);
      expect(await payloadNow()).not.toContain(APPLE);
      expect(await payloadNow()).toContain(GOOGLE);
    }
    expect((await runAt(QUIET + 4 * MINUTE, undefined, { push })).outcomes).toEqual(['done']);
    expect(await rowsOf('jobs')).toEqual([]);
  });

  it('leave with the job after its fifth failure', async () => {
    await signedIn(null, { subs });
    await env.LEDGER.prepare('UPDATE jobs SET attempts = 4').run();
    const push = { send: () => Promise.reject(new Error('SENTINEL')) };
    expect((await runAt(QUIET, undefined, { push })).outcomes).toEqual(['final']);
    const jobs = JSON.stringify(await rowsOf('jobs'));
    expect(jobs).toContain('owner_alert:job_failed');
    expect(jobs).not.toContain('https:');
  });

  it('are not stored for a payload that cannot be read, which ends', async () => {
    await queue({ id: 'alert:x:1', kind: 'alert', ref_id: null, payload: { subs } });
    expect((await runAt(QUIET)).outcomes).toEqual(['final']);
    expect(JSON.stringify(await rowsOf('jobs'))).not.toContain('https:');
  });
});
