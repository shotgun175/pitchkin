import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { apply } from '../helpers/apply';
import { ledger } from '../helpers/db';
import { HOUR, MINUTE, queue, runAt, waiting } from '../helpers/jobs';
import { op } from '../helpers/plan';
import { small, tablesWith } from '../helpers/purge';
import { fakeSender } from '../helpers/push';
import { emptyLedger } from '../helpers/signin';
import { makeAccount, makeDevice } from '../helpers/world';

const START = TEST_EPOCH + 12 * HOUR + 10 * MINUTE;
const APPLE = 'https://web.push.apple.com/';

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.prepare('DELETE FROM usage_daily').run();
});
afterEach(() => overrideDeps(null));

/** An account with some phones that take messages, and how often somebody signed in to it. */
type Person = { id: string; name: string; signIns: number; device: string };

/** Makes one, whose phones have its name and a number as their address. */
async function person(name: string, phones: number, o: { role?: 'owner' } = {}): Promise<Person> {
  const id = await makeAccount(o);
  for (let i = 0; i < phones; i += 1)
    await makeDevice({ account: id, endpoint: `${APPLE}${name}-${i}`, lastSeenAt: TEST_EPOCH });
  // The one with the number 0 is the one made first.
  await env.LEDGER.prepare(
    'UPDATE devices SET created_at = CAST(substr(push_endpoint, ?2) AS INTEGER) WHERE account_id = ?1',
  )
    .bind(id, `${APPLE}${name}-`.length + 1)
    .run();
  const { id: device } = await makeDevice({ account: id });
  return { id, name, signIns: 0, device };
}

/** Signs somebody in to an account from a new device, and queues the alert as a sign-in does. */
async function signIn(to: Person, now: number): Promise<void> {
  to.signIns += 1;
  await ledger().run(
    HOT_STATEMENTS.queueAlert,
    to.id,
    `alert:${to.id}:${to.signIns}`,
    JSON.stringify({ e: 'device.signin', l: `${to.name}#${to.signIns}` }),
    to.device,
    now,
    0,
  );
}

/** The minute at which each alert reached the first phone of its account, by the alert's label. */
type Told = Record<string, number>;

/** Lets a run happen each minute, after what happens in it, and gives when everybody was told. */
async function play(minutes: number, happens: (minute: number) => Promise<unknown>): Promise<Told> {
  const told: Told = {};
  for (let minute = 0; minute < minutes; minute += 1) {
    const now = START + minute * MINUTE;
    await happens(minute);
    const push = fakeSender();
    await runAt(now, undefined, { push });
    for (const { to, body } of push.sent) {
      const label = String((body as { l?: string; m?: string }).l ?? 'owner');
      if (label === 'owner' || to.endpoint.endsWith('-0')) told[label] ??= minute;
    }
  }
  return told;
}

describe('whoever is attacked', () => {
  it('is told in time while somebody signs in to its account as well', async () => {
    const [other, victim] = [await person('a', 20), await person('victim', 3)];
    const told = await play(60, async (minute) => {
      const now = START + minute * MINUTE;
      if (minute % 4 === 0) await signIn(other, now - 9);
      if (minute >= 4 && minute < 34) await signIn(victim, now - 5);
    });
    expect(told['victim#1']).toBe(4);
    // The others come a minute later for each that waits, which their own number decides.
    expect(told['victim#2']).toBeLessThanOrEqual(7);
  }, 120_000);

  it('shares a run with 4 others, also when nothing can be sent', async () => {
    const all: Person[] = [];
    for (let i = 0; i < 5; i += 1) all.push(await person(`a${i}`, 20));
    for (const one of all) await signIn(one, START - 9);
    await queue({ id: 'sweep:alerts', kind: 'sweep', due_at: START - 9 });
    // A failure is stored on the device, which costs a run the most.
    const push = fakeSender(() => 503);
    const { outcomes } = await runAt(START + MINUTE, undefined, { push });
    expect(push.sent.map(({ to }) => to.endpoint).sort()).toEqual(
      all.map(({ name }) => `${APPLE}${name}-0`),
    );
    expect(outcomes).toEqual(Array.from({ length: 6 }, () => 'again'));
  });

  it('waits one run more at most for 10 accounts that have an alert due in each run', async () => {
    const others: Person[] = [];
    for (let i = 0; i < 10; i += 1) others.push(await person(`a${i}`, 20));
    const victim = await person('victim', 1);
    const told = await play(16, async (minute) => {
      const now = START + minute * MINUTE;
      if (minute === 0)
        for (const other of others) for (let i = 0; i < 20; i += 1) await signIn(other, now - HOUR);
      if (minute === 12) await signIn(victim, now - 5);
    });
    expect(told['victim#1']).toBeLessThanOrEqual(13);
  }, 120_000);

  it('does not stop the purge of a group, whoever has alerts due all the time', async () => {
    const others: Person[] = [];
    for (let i = 0; i < 6; i += 1) others.push(await person(`a${i}`, 20));
    const { g, ana } = await small();
    await apply(ana, [op('group.delete', { g, b: 1 })], { now: START - 90 * 24 * HOUR - 1 });
    await play(30, async (minute) => {
      const now = START + minute * MINUTE;
      if (minute === 0)
        for (const other of others) for (let i = 0; i < 40; i += 1) await signIn(other, now - 9);
    });
    expect(await tablesWith(g)).toEqual([]);
  }, 120_000);

  it('is told in time whatever 5 accounts with all that they may do have waiting', async () => {
    const others: Person[] = [];
    for (let i = 0; i < 5; i += 1) others.push(await person(`a${i}`, 20));
    const times = [0, 20, 32, 45, 70, 100];
    const victims = await Promise.all(times.map((at) => person(`v${at}`, 2)));
    const owner = await person('owner', 1, { role: 'owner' });
    await env.LEDGER.prepare(
      "INSERT INTO meta (key, value) VALUES ('owner_setup_done', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1",
    )
      .bind(owner.id)
      .run();
    let swept: number | null = null;
    const told = await play(110, async (minute) => {
      const now = START + minute * MINUTE;
      // 20 sign-ins with a password and 20 with a passkey in each of them, on both sides of midnight.
      if (minute < 2)
        for (const other of others) for (let i = 0; i < 40; i += 1) await signIn(other, now - 9);
      for (const [i, at] of times.entries()) {
        const one = victims[i];
        if (minute === at && one !== undefined) {
          await signIn(one, now - 5);
          await signIn(one, now - 4);
        }
      }
      // Not in the fifth minute, in which it would go before the others anyway.
      if (minute === 41) {
        await queue({
          id: 'owner_alert:csp:2026-10-15',
          kind: 'owner_alert',
          due_at: now - 1,
          payload: { m: 'csp', at: now },
        });
        await queue({ id: 'sweep:alerts', kind: 'sweep', due_at: now - 1 });
      }
      if (minute === 46)
        swept = ((await waiting())['sweep:alerts'] as { due_at: number }).due_at - now;
    });
    const late = times.map((at) => (told[`v${at}#1`] ?? 999) - at);
    expect(Math.max(...late), JSON.stringify([late, told['owner']])).toBeLessThanOrEqual(1);
    expect(told['owner']).toBe(41);
    expect(swept).toBeGreaterThan(0);
  }, 300_000);

  it.each([1, 2, 4, 5, 10])(
    'is told in time while %i other accounts have an alert due all the time',
    async (attackers) => {
      const others: Person[] = [];
      for (let i = 0; i < attackers; i += 1) others.push(await person(`a${i}`, 20));
      const victim = await person('victim', 1);
      const told = await play(45, async (minute) => {
        const now = START + minute * MINUTE;
        if (minute % 4 === 0) for (const other of others) await signIn(other, now - 9);
        // Twice, right after the others: having more alerts than they must not put it behind them.
        if (minute === 4) for (const before of [5, 4]) await signIn(victim, now - before);
      });
      const later = Math.floor(attackers / 5);
      expect(told['victim#1']).toBeLessThanOrEqual(attackers > 5 ? 5 : 4);
      expect(told['victim#2']).toBeLessThanOrEqual(5 + 2 * later);
    },
    120_000,
  );
});
