import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { ledger } from '../helpers/db';
import { HOUR, MINUTE, runAt, waiting } from '../helpers/jobs';
import { fakeSender, subscriptionAt } from '../helpers/push';
import { call } from '../helpers/request';
import { cookieOf, emptyLedger, post } from '../helpers/signin';
import {
  fakePasswords,
  makeLink,
  makeToken,
  NOW_S,
  setPasswordTime,
  withTokens,
} from '../helpers/tokens';
import { makeAccount, makeDevice } from '../helpers/world';

/** Not a fifth minute, in which other jobs go before most alerts. */
const START = TEST_EPOCH + 31 * MINUTE;
const PW = TEST_EPOCH - 24 * HOUR;
const APPLE = 'https://web.push.apple.com/';

let passwords = fakePasswords(PW);
let account = '';
beforeEach(async () => {
  passwords = fakePasswords(PW);
  await emptyLedger();
  account = await makeAccount();
  await makeLink(account);
  await setPasswordTime(account, PW);
});
afterEach(() => overrideDeps(null));

/** Signs in with the password through the route, and gives the cookie of the device. */
async function signIn(cookie?: string): Promise<string> {
  withTokens({ clock: testClock(START), passwords });
  const at = NOW_S - 1 + (START - TEST_EPOCH) / 1_000;
  const idToken = await makeToken({ iat: at, auth_time: at, exp: at + 3_600 });
  const response = await post('/api/auth/signin', { idToken, locale: 'en' }, cookie);
  expect(response.status).toBe(200);
  return cookieOf(response) as string;
}

/** Has the password changed at Google, which the next sign-in notices. */
const newPassword = (): void => {
  passwords = fakePasswords(PW + HOUR);
};

type Sent = { minute: number; to: string; e: string };

/** Lets a run happen each minute from one on, and gives what was sent to phones whose name begins so. */
async function runs(n: number, name: string, from = 0): Promise<Sent[]> {
  const all: Sent[] = [];
  for (let minute = from; minute < n; minute += 1) {
    const push = fakeSender();
    await runAt(START + minute * MINUTE + 1, undefined, { push });
    for (const { to, body } of push.sent)
      if (to.endpoint.startsWith(APPLE + name))
        all.push({
          minute,
          to: to.endpoint.slice(APPLE.length),
          e: (body as { e: string }).e,
        });
  }
  return all;
}

/** Accounts with 20 phones each, and 40 alerts of which one is served in each run that comes to them. */
async function flood(attackers: number): Promise<void> {
  for (let i = 0; i < attackers; i += 1) {
    const other = await makeAccount();
    for (let k = 0; k < 20; k += 1)
      await makeDevice({ account: other, endpoint: `${APPLE}a${i}-${k}` });
    const { id } = await makeDevice({ account: other });
    const payload = JSON.stringify({ e: 'device.signin', l: 'x' });
    for (let n = 1; n <= 40; n += 1)
      await ledger().run(
        HOT_STATEMENTS.queueAlert,
        ...[other, `alert:${other}:${n}`, payload, id, START - HOUR, 0],
      );
  }
  await runs(0, 'a', -10);
}

describe('the alert about a new password', () => {
  it.each([
    [1, 0],
    [5, 0],
    [10, 1],
  ])(
    'comes before 19 sign-ins to the account, beside %i others that flood',
    async (attackers, late) => {
      await flood(attackers);
      for (const n of [0, 1]) await makeDevice({ account, endpoint: `${APPLE}victim${n}` });
      // Somebody who knows the password signs in 19 times, and then has it changed.
      for (let i = 0; i < 19; i += 1) await signIn();
      newPassword();
      await signIn();
      const sent = await runs(5, 'victim');
      expect(sent[0]).toMatchObject({ e: 'password.changed' });
      expect(sent[0]?.minute).toBeLessThanOrEqual(late);
      expect(sent.map(({ to }) => to).sort()).toEqual(['victim0', 'victim1']);
    },
    120_000,
  );

  it('comes first too when the device of the other person stays signed in and takes messages', async () => {
    await makeDevice({ account, endpoint: `${APPLE}victim` });
    const thief = await makeDevice({ account, endpoint: `${APPLE}thief` });
    for (let i = 0; i < 18; i += 1) await signIn();
    newPassword();
    await signIn(thief.cookie);
    expect(await runs(1, 'victim')).toEqual([{ minute: 0, to: 'victim', e: 'password.changed' }]);
  }, 60_000);

  it('goes on before the others with the phones that a run did not come to', async () => {
    for (let i = 0; i < 12; i += 1)
      await makeDevice({ account, endpoint: `${APPLE}victim${String(i).padStart(2, '0')}` });
    for (let i = 0; i < 5; i += 1) await signIn();
    newPassword();
    await signIn();
    const sent = await runs(3, 'victim');
    expect(sent.map(({ minute }) => minute)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2]);
    expect(new Set(sent.map(({ e }) => e))).toEqual(new Set(['password.changed']));
  }, 60_000);

  it('takes no alert from the phone that stays signed in', async () => {
    const mine = await makeDevice({ account, endpoint: `${APPLE}mine` });
    await makeDevice({ account, endpoint: `${APPLE}other` });
    await signIn();
    newPassword();
    await signIn(mine.cookie);
    expect(Object.keys(await waiting())).toHaveLength(2);
    // It is told of the sign-in before, and the other phone of the password.
    const sent = await runs(3, '');
    expect(sent.map(({ to, e }) => [to, e]).sort()).toEqual([
      ['mine', 'device.signin'],
      ['other', 'password.changed'],
    ]);
  });

  it('leaves alerts for a new phone that has no address yet', async () => {
    await makeDevice({ account, endpoint: `${APPLE}lost` });
    await signIn();
    newPassword();
    const cookie = await signIn();
    const { endpoint, p256dh, auth } = subscriptionAt(`${APPLE}new`);
    const body = { endpoint, keys: { p256dh, auth } };
    const stored = await call('/api/push/subscription', { method: 'PUT', body, cookie });
    expect(stored.status).toBeLessThan(300);
    const sent = await runs(3, '');
    expect(sent.map(({ to, e }) => [to, e]).sort()).toEqual([
      ['lost', 'password.changed'],
      ['new', 'device.signin'],
    ]);
  });
});
