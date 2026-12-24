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
  await env.LEDGER.prepare('DELETE FROM usage_daily').run();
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

  it.each([
    ['was signed out', 'UPDATE devices SET revoked_at = 5'],
    ['had its session ended', 'UPDATE accounts SET session_epoch = 2'],
    ['ran out', 'UPDATE devices SET expires_at = 5'],
    [
      'went to another account',
      'UPDATE devices SET account_id = (SELECT id FROM accounts WHERE id <> devices.account_id)',
    ],
    ['gave up its subscription', 'UPDATE devices SET push_endpoint = NULL'],
    ['is of an account that was deactivated', "UPDATE accounts SET status = 'deactivated'"],
  ])('skips a device that %s between two runs', async (_name, sql) => {
    await makeAccount();
    await signedIn(null);
    for (let i = 0; i < 7; i += 1) await phone(`${i}`);
    const push = fakeSender();
    await runAt(QUIET, undefined, { push });
    await env.LEDGER.prepare(sql).run();
    expect((await runAt(QUIET + MINUTE, undefined, { push })).outcomes).toEqual(['done']);
    expect(push.sent).toHaveLength(5);
  });

  /** Lets a push service fail for some minutes, and gives the minutes at which something was sent. */
  async function outage(
    minutes: number,
    answer: 503 | 0,
  ): Promise<{ sent: number[]; log: string[] }> {
    await signedIn(null);
    await phone('one');
    const [sent, log]: [number[], string[]] = [[], []];
    for (let next = 0; next < 1_000;) {
      const push = fakeSender(() =>
        next >= minutes ? 201 : answer === 0 ? { status: 0 } : answer,
      );
      const line = await runAt(QUIET + next * MINUTE, undefined, { push });
      if (push.sent.length > 0) sent.push(next);
      log.push(...line.log.errors.map(({ code }) => code));
      const job = (await waiting())[`alert:${account}:3`] as { due_at: number } | undefined;
      if (job === undefined) break;
      next = (job.due_at - QUIET) / MINUTE;
    }
    return { sent, log };
  }

  it.each([
    [5, 503, [0, 1, 6]],
    [40, 503, [0, 1, 6, 36, 156]],
    [40, 0, [0, 1, 6, 36, 156]],
  ] as const)(
    'comes through after %i minutes of trouble at a push service (%i), and the phone keeps its subscription',
    async (minutes, answer, times) => {
      expect(await outage(minutes, answer)).toEqual({ sent: [...times], log: [] });
      expect(await rowsOf('devices')).toMatchObject([
        { push_endpoint: `${APPLE}one`, push_failures: 0 },
      ]);
    },
  );

  it('is given up after the fifth try, which is logged and counted', async () => {
    expect(await outage(999, 503)).toEqual({ sent: [0, 1, 6, 36, 156], log: ['push_lost'] });
    expect(await waiting()).not.toHaveProperty(`alert:${account}:3`);
    expect(await rowsOf('usage_daily')).toContainEqual(
      expect.objectContaining({ metric: 'push_lost', value: 1 }),
    );
  });

  it('leaves a phone alone for the time it failed, and tries the others each minute', async () => {
    await signedIn(null);
    await phone('bad', { lastSeenAt: TEST_EPOCH - 1 });
    for (let i = 0; i < 9; i += 1) await phone(`${i}`, { lastSeenAt: TEST_EPOCH + i });
    const push = fakeSender(({ endpoint }) => (endpoint.endsWith('bad') ? 500 : 201));
    await runAt(QUIET, undefined, { push });
    await runAt(QUIET + MINUTE, undefined, { push });
    expect(toWhom(push)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', 'bad']);
    await runAt(QUIET + 2 * MINUTE, undefined, { push });
    expect(toWhom(push).slice(-2)).toEqual(['bad', 'bad']);
    expect(push.sent).toHaveLength(11);
    expect(await rowsOf('jobs')).toMatchObject([{ due_at: QUIET + 7 * MINUTE }]);
  });

  it('waits as long as a service asks, and not for the others', async () => {
    await signedIn(null);
    await phone('slow', { lastSeenAt: TEST_EPOCH - 1 });
    for (let i = 0; i < 5; i += 1)
      await phone('', { endpoint: `${GOOGLE}${i}`, lastSeenAt: TEST_EPOCH + i });
    const answers = { status: 429, retryAfter: 600 };
    const push = fakeSender(({ endpoint }) => (endpoint.startsWith(APPLE) ? answers : 201));
    await runAt(QUIET, undefined, { push });
    expect(push.sent).toHaveLength(5);
    // One of Google's was too many for the run: the alert keeps its place, and the next run goes on.
    expect(await rowsOf('jobs')).toMatchObject([{ due_at: QUIET - MINUTE }]);
    await runAt(QUIET + MINUTE, undefined, { push });
    expect(push.sent.slice(5).map(({ to }) => to.endpoint)).toEqual([`${GOOGLE}4`]);
    expect(await rowsOf('jobs')).toMatchObject([{ due_at: QUIET + 10 * MINUTE }]);
    await runAt(QUIET + 10 * MINUTE, undefined, { push });
    expect(push.sent).toHaveLength(7);
    expect(await rowsOf('devices')).toContainEqual(expect.objectContaining({ push_failures: 1 }));
  });

  it.each([
    ['503', APPLE, 503],
    ['429 that names no time', APPLE, { status: 429, retryAfter: null }],
    ['429 that asks for a minute', APPLE, { status: 429, retryAfter: 60 }],
    ['406 of Windows', 'https://db5p.notify.windows.com/w/', 406],
  ] as const)(
    'lives for more than two hours and a half with %s',
    async (_name, host, answer) => {
      const keys = { p256dh: 'key', auth: 'auth' };
      await signedIn(null, { subs: [{ endpoint: `${host}a`, keys }] });
      const push = fakeSender(() => answer);
      const tried: number[] = [];
      for (let minute = 0; minute < 170; minute += 1) {
        const before = push.sent.length;
        await runAt(QUIET + minute * MINUTE, undefined, { push });
        if (push.sent.length > before) tried.push(minute);
      }
      expect(tried).toEqual([0, 1, 6, 36, 156]);
      expect(await waiting()).not.toHaveProperty(`alert:${account}:3`);
    },
    60_000,
  );

  it('counts as tried once each phone that is left was, and not before', async () => {
    await signedIn(null);
    for (let i = 0; i < 7; i += 1) await phone('', { endpoint: `${GOOGLE}${i}` });
    const ranks: unknown[] = [];
    for (let i = 0; i < 3; i += 1) {
      await runAt(QUIET + i * MINUTE, undefined, { push: fakeSender(() => 503) });
      ranks.push((await rowsOf('jobs'))[0]?.['rank']);
    }
    // 5 of the 7 are tried first, and the other two before anybody has a second try.
    expect(ranks).toEqual([2, 3, 3]);
  });

  it('tries every phone once before any has a second try, however many fail', async () => {
    await signedIn(null);
    await phone('first', { lastSeenAt: TEST_EPOCH - 1 });
    for (let i = 0; i < 17; i += 1) await phone(`fails${i}`, { lastSeenAt: TEST_EPOCH + i });
    await phone('behind', { lastSeenAt: TEST_EPOCH + 17 });
    const told: Record<string, number> = {};
    for (let i = 0; i < 8; i += 1) {
      const push = fakeSender(({ endpoint }) => (endpoint.includes('fails') ? 503 : 201));
      await runAt(QUIET + i * MINUTE, undefined, { push });
      for (const name of toWhom(push)) if (!name.startsWith('fails')) told[name] = i;
    }
    // 19 phones at 5 a run: the last of them has its turn in the fourth.
    expect(told).toEqual({ first: 0, behind: 3 });
  });

  it('reaches everybody it was for, however many sign in while it is under way', async () => {
    await signedIn(null);
    for (let i = 0; i < 12; i += 1) await phone(`${i}`, { lastSeenAt: TEST_EPOCH + i });
    const push = fakeSender();
    await runAt(QUIET, undefined, { push });
    for (let i = 0; i < 20; i += 1) await phone(`late${i}`, { lastSeenAt: QUIET + i });
    for (let i = 1; i < 4; i += 1) await runAt(QUIET + i * MINUTE, undefined, { push });
    expect(toWhom(push)).toEqual(Array.from({ length: 12 }, (_, i) => `${i}`).sort());
    expect(await waiting()).toEqual({});
  });

  it('stops for a service in the whole run, but only who was told to wait does so later', async () => {
    const push = fakeSender(({ endpoint }) =>
      endpoint.endsWith('a') ? { status: 429, retryAfter: 86_400 } : 201,
    );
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
    expect(toWhom(push)).toEqual(['a']);
    // The other one was never answered: it keeps its place for the next run, and no try was counted.
    const jobs = await waiting();
    expect(jobs['alert:b:1']).toMatchObject({ due_at: 1 });
    expect(String((jobs['alert:b:1'] as { payload: string }).payload)).not.toContain('runs');
    // No service holds up an alert for more than a quarter of an hour.
    expect(jobs['alert:a:1']).toMatchObject({ due_at: QUIET + 15 * MINUTE });
    const next = fakeSender();
    await runAt(QUIET + MINUTE, undefined, { push: next });
    expect(toWhom(next)).toEqual(['b']);
    expect(Object.keys(await waiting())).toEqual(['alert:a:1']);
  });

  it('counts and logs that a copied subscription was refused, also after a new key', async () => {
    await env.LEDGER.prepare("INSERT INTO meta VALUES ('vapid_rotated_at', ?1)")
      .bind(String(QUIET - 24 * HOUR))
      .run();
    const keys = { p256dh: 'key', auth: 'auth' };
    await signedIn(null, { subs: [{ endpoint: `${APPLE}copied`, keys }] });
    const { log } = await runAt(QUIET, undefined, { push: fakeSender(() => 403) });
    expect(log.errors).toEqual([{ rid: '', name: 'PushError', code: 'push_auth' }]);
    expect(await rowsOf('usage_daily')).toContainEqual(
      expect.objectContaining({ metric: 'push_auth_errors', value: 1 }),
    );
  });

  it('is a message of its own on a phone that is off, beside the one before it', async () => {
    await phone('one');
    for (const n of [4, 5])
      await queue({
        id: `alert:${account}:${n}`,
        kind: 'alert',
        ref_id: account,
        payload: { e: 'device.signin', l: 'x' },
      });
    const push = fakeSender();
    // One of an account has its turn in a run.
    for (const at of [QUIET, QUIET + MINUTE]) await runAt(at, undefined, { push });
    expect(new Set(push.sent.map(({ topic }) => topic)).size).toBe(2);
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
    for (const minutes of [0, 1, 6, 36]) {
      const { outcomes } = await runAt(QUIET + minutes * MINUTE, undefined, { push });
      expect(outcomes[0]).toBe('again');
      expect(await payloadNow()).not.toContain(APPLE);
      expect(await payloadNow()).toContain(GOOGLE);
    }
    const { outcomes } = await runAt(QUIET + 156 * MINUTE, undefined, { push });
    expect(outcomes[0]).toBe('done');
    expect(Object.keys(await waiting()).filter((id) => id.startsWith('alert:'))).toEqual([]);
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
    await queue({ id: 'alert:x:1', kind: 'alert', payload: { subs } });
    expect((await runAt(QUIET)).outcomes).toEqual(['final']);
    expect(JSON.stringify(await rowsOf('jobs'))).not.toContain('https:');
  });
});
