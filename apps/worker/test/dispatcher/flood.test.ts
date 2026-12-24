import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { ledger } from '../helpers/db';
import { HOUR, MINUTE, queue, runAt, waiting } from '../helpers/jobs';
import { fakeSender } from '../helpers/push';
import { emptyLedger, rowsOf } from '../helpers/signin';
import { makeAccount, makeDevice } from '../helpers/world';

/** A time at which nothing is seeded. */
const NOON = TEST_EPOCH + 12 * HOUR + 10 * MINUTE;
const APPLE = 'https://web.push.apple.com/';

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.prepare('DELETE FROM usage_daily').run();
});
afterEach(() => overrideDeps(null));

/** Queues the alert about event n of an account, as the sign-in of a device does. */
const alertOf = (account: string, n: number, device: string, now = NOON, copy = 0) =>
  ledger().run(
    HOT_STATEMENTS.queueAlert,
    account,
    `alert:${account}:${n}`,
    JSON.stringify({ e: 'device.signin', l: 'x' }),
    device,
    now,
    copy,
  );

/** Signs somebody in again and again, each time on a new device with an address of its own or not. */
async function flood(times: number, address: (i: number) => string): Promise<string> {
  const account = await makeAccount();
  await makeDevice({ account, endpoint: address(-1) });
  for (let i = 0; i < times; i += 1) {
    const { id } = await makeDevice({ account, endpoint: address(i), lastSeenAt: TEST_EPOCH + i });
    await alertOf(account, i + 10, id, NOON - MINUTE);
  }
  return account;
}

/** An account with a phone, to which somebody signs in from a new device at a time. */
async function victim(at: number): Promise<void> {
  const account = await makeAccount();
  await makeDevice({ account, endpoint: `${APPLE}victim` });
  await alertOf(account, 10, (await makeDevice({ account })).id, at);
}

/** Runs each minute from a time until the phone of the victim got its alert, and gives how many it took. */
async function runsUntilTold(from: number): Promise<number> {
  const push = fakeSender();
  for (let i = 0; i < 60; i += 1) {
    await runAt(from + i * MINUTE, undefined, { push });
    if (push.sent.some(({ to }) => to.endpoint === `${APPLE}victim`)) return i + 1;
  }
  return 60;
}

describe('one account that floods', () => {
  it.each([
    ['one address', () => `${APPLE}same`],
    ['many addresses', (i: number) => `${APPLE}${i}`],
  ])(
    'holds up no alert of another one, with %s',
    async (_name, address) => {
      await flood(60, address);
      await victim(NOON);
      expect(await runsUntilTold(NOON)).toBeLessThanOrEqual(2);
    },
    60_000,
  );

  it('holds up none either once many of its alerts are due', async () => {
    await flood(60, (i) => `${APPLE}${i}`);
    const push = fakeSender();
    for (let i = 0; i < 20; i += 1) await runAt(NOON + i * MINUTE, undefined, { push });
    await victim(NOON + 20 * MINUTE);
    // Other work that waits as well takes no place from it, nor do older alerts.
    await queue(
      ...['alerts', 'counters'].map((n) => ({ id: `sweep:${n}`, kind: 'sweep', due_at: NOON })),
    );
    expect(await runsUntilTold(NOON + 20 * MINUTE)).toBeLessThanOrEqual(2);
  }, 60_000);

  it('leaves the other jobs of a run to it', async () => {
    const account = await makeAccount();
    for (let i = 0; i < 10; i += 1) {
      await makeDevice({ account, endpoint: `${APPLE}${i}` });
      const { id } = await makeDevice({ account });
      await alertOf(account, i + 10, id, NOON - HOUR);
    }
    await queue({ id: 'sweep:alerts', kind: 'sweep', due_at: NOON });
    const line = await runAt(NOON, undefined, { push: fakeSender() });
    expect(line.jobs.at(-1)).toBe('sweep');
    expect(line.outcomes.at(-1)).toBe('again');
    expect(Number(((await waiting())['sweep:alerts'] as { due_at: number }).due_at)).toBe(
      NOON + 55 * MINUTE,
    );
  });
});

describe('the alerts of an account', () => {
  it('come a minute later for each that waits, half an hour at most, and the first at once', async () => {
    const [account, other] = [await makeAccount(), await makeAccount()];
    const { id } = await makeDevice({ account });
    await makeDevice({ account });
    for (let i = 0; i < 33; i += 1) await alertOf(account, i + 10, id);
    const { id: mine } = await makeDevice({ account: other });
    await makeDevice({ account: other });
    await alertOf(other, 10, mine);
    const late = async (who: string): Promise<number[]> =>
      (await rowsOf('jobs'))
        .filter((row) => row['ref_id'] === who)
        .map((row) => (Number(row['due_at']) - NOON) / MINUTE);
    expect(await late(account)).toEqual([...Array.from({ length: 30 }, (_, i) => i), 30, 30, 30]);
    expect(await late(other)).toEqual([0]);
  });

  /** The numbers from one up to another, without it. */
  const upTo = (from: number, to: number): number[] =>
    Array.from({ length: to - from }, (_, i) => from + i);

  it.each([
    [3, upTo(0, 3)],
    [20, upTo(0, 20)],
    [21, [...upTo(0, 10), ...upTo(11, 21)]],
    [35, [...upTo(0, 10), ...upTo(25, 35)]],
  ])(
    'go of %i devices to the 10 that came first and the 10 that came last, copied or not',
    async (n, those) => {
      const account = await makeAccount();
      for (let i = n - 1; i >= 0; i -= 1)
        await makeDevice({ account, endpoint: `${APPLE}${i}`, lastSeenAt: TEST_EPOCH + i });
      const { id } = await makeDevice({ account });
      await alertOf(account, 10, id, NOON, 1);
      const expected = those.map((i) => `${APPLE}${i}`);
      const { subs } = JSON.parse(String((await rowsOf('jobs'))[0]?.['payload'])) as {
        subs: { endpoint: string }[];
      };
      expect(subs.map(({ endpoint }) => endpoint)).toEqual(expected);
      const targets = await ledger().all<{ endpoint: string }>(
        HOT_STATEMENTS.pushTargets,
        account,
        null,
        NOON,
      );
      expect(targets.map(({ endpoint }) => endpoint)).toEqual(expected);
    },
  );
});
