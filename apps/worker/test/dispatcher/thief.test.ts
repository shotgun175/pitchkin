import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { CAPS } from '../../src/limits';
import { ledger } from '../helpers/db';
import { HOUR, MINUTE, runAt } from '../helpers/jobs';
import { fakeSender, RFC } from '../helpers/push';
import { call } from '../helpers/request';
import { cookieOf, emptyLedger, post, rowsOf } from '../helpers/signin';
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
/** How many accounts flood beside the one that the thief is in. */
const BESIDE = [0, 1, 5, 10];

let passwords = fakePasswords(PW);
let changes = 0;
let account = '';
beforeEach(async () => {
  passwords = fakePasswords(PW);
  changes = 0;
  await emptyLedger();
  account = await makeAccount();
  await makeLink(account);
  await setPasswordTime(account, PW);
});
afterEach(() => overrideDeps(null));

/** A token of the password, typed just now. */
async function token(): Promise<string> {
  withTokens({ clock: testClock(START), passwords });
  const at = NOW_S - 1 + (START - TEST_EPOCH) / 1_000;
  return makeToken({ iat: at, auth_time: at, exp: at + 3_600 });
}

/** Signs in with the password through the route, and gives the cookie of the device. */
async function signIn(cookie?: string): Promise<string> {
  const response = await post('/api/auth/signin', { idToken: await token(), locale: 'en' }, cookie);
  expect(response.status).toBe(200);
  return cookieOf(response) as string;
}

/** Has the password changed at Google once more, which the next sign-in notices. */
const newPassword = (): void => {
  changes += 1;
  passwords = fakePasswords(PW + changes * HOUR);
};

/** Stores where a device takes messages, through the route. */
async function subscribe(cookie: string, name: string, p256dh = RFC.p256dh): Promise<void> {
  withTokens({ clock: testClock(START), passwords });
  const body = { endpoint: `${APPLE}${name}`, keys: { p256dh, auth: RFC.auth } };
  const stored = await call('/api/push/subscription', { method: 'PUT', body, cookie });
  expect(stored.status).toBeLessThan(300);
}

type Sent = { minute: number; to: string; e: string };

/**
 * Lets a run happen each minute from one on, and gives what was sent to phones whose name begins so. A
 * phone whose name says that it fails is never reached.
 */
async function runs(n: number, name: string, from = 0): Promise<Sent[]> {
  const all: Sent[] = [];
  for (let minute = from; minute < n; minute += 1) {
    const push = fakeSender(({ endpoint }) => (endpoint.includes('fails') ? { status: 0 } : 201));
    await runAt(START + minute * MINUTE + 1, undefined, { push });
    for (const { to, body } of push.sent)
      if (to.endpoint.startsWith(APPLE + name))
        all.push({ minute, to: to.endpoint.slice(APPLE.length), e: (body as { e: string }).e });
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
  if (attackers > 0) await runs(0, 'a', -10);
}

/** The phones of the person, made before anybody else came, by their names. */
async function phones(n: number): Promise<string[]> {
  const names = Array.from({ length: n }, (_, i) => `victim${String(i).padStart(2, '0')}`);
  for (const name of names) await makeDevice({ account, endpoint: `${APPLE}${name}` });
  return names;
}

/** The minutes in which something was sent, in order. */
const minutesOf = (sent: Sent[]): number[] => sent.map(({ minute }) => minute);

describe('somebody who knows the password and wants the alert about a new one to come late', () => {
  // Runs that the alert may be late by: the turns of the accounts beside it, and nothing of its own.
  // Beside many of them a turn is one message, so the second phone comes a turn later.
  const LATE = [0, 0, 0, 2];

  it.each(BESIDE.map((n, i) => [n, LATE[i] ?? 0] as const))(
    'gains nothing by signing in with a replaced secret of their own, beside %i others that flood',
    async (attackers, late) => {
      await flood(attackers);
      const names = await phones(2);
      const first = await signIn();
      // The same device once more: its first secret is a replaced one from here on.
      await signIn(first);
      // Each of these looks like a phone that never heard of its last sign-in.
      for (let i = 0; i < 16; i += 1) await signIn(first);
      const waits = (await rowsOf('jobs')).filter(({ ref_id }) => ref_id === account);
      expect(waits).toHaveLength(17);
      // They still take the addresses along, and stand with the other sign-ins.
      expect(waits.filter(({ payload }) => String(payload).includes('subs'))).toHaveLength(16);
      expect(new Set(waits.map(({ rank }) => rank))).toEqual(new Set([2]));
      newPassword();
      await signIn();
      const sent = await runs(late + 3, 'victim');
      const told = sent.filter(({ e }) => e === 'password.changed');
      expect(told.map(({ to }) => to).sort()).toEqual(names);
      expect(Math.min(...minutesOf(told))).toBeLessThanOrEqual(late);
      expect(Math.max(...minutesOf(told))).toBeLessThanOrEqual(late + (attackers < 5 ? 0 : 2));
      // Nothing else of the account went out before it.
      expect(sent[0]).toMatchObject({ e: 'password.changed' });
    },
    180_000,
  );

  // The last of 12 phones is told after so many runs at most. Beside five accounts and more a turn comes
  // every other run and is one message.
  const LAST = [2, 6, 24, 26];

  it.each(BESIDE.map((n, i) => [n, LAST[i] ?? 0] as const))(
    'gains nothing by 10 more new passwords while 12 phones wait, beside %i others that flood',
    async (attackers, last) => {
      await flood(attackers);
      const names = await phones(12);
      newPassword();
      let cookie = await signIn();
      // Each new password is seen by a new device, which signs the one before it out and tells it.
      for (let i = 0; i < 10; i += 1) {
        await subscribe(cookie, `thief${i}`);
        newPassword();
        cookie = await signIn();
      }
      const sent = await runs(last + 22, '');
      const mine = sent.filter(({ to }) => to.startsWith('victim'));
      const theirs = sent.filter(({ to }) => to.startsWith('thief'));
      expect(mine.map(({ to }) => to).sort()).toEqual(names);
      expect(new Set(mine.map(({ e }) => e))).toEqual(new Set(['password.changed']));
      expect(theirs).toHaveLength(10);
      // The alert that was made first is done before the second one starts.
      expect(Math.max(...minutesOf(mine))).toBeLessThanOrEqual(Math.min(...minutesOf(theirs)));
      expect(Math.max(...minutesOf(mine))).toBeLessThanOrEqual(last);
      if (attackers === 0) expect(minutesOf(mine)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2]);
    },
    240_000,
  );

  it('gains nothing by devices that were made long ago and came to the account just now', async () => {
    const names = await phones(2);
    // Twenty phones that were guests since the day before sign in: all that a day allows.
    let last = '';
    for (let i = 0; i < 20; i += 1) {
      const guest = await makeDevice({ lastSeenAt: TEST_EPOCH - 24 * HOUR });
      last = await signIn(guest.cookie);
      await subscribe(last, `thief${i}`);
    }
    newPassword();
    const changed = await post('/api/auth/password-changed', { idToken: await token() }, last);
    expect(changed.status).toBe(200);
    const sent = (await runs(1, 'victim')).filter(({ e }) => e === 'password.changed');
    expect(sent.map(({ to }) => to).sort()).toEqual(names);
  }, 120_000);

  /** Devices of the account that came one after the other, with addresses of these names. */
  async function came(name: string, n: number, since: number): Promise<{ cookie: string }[]> {
    const made: { cookie: string }[] = [];
    for (let i = 0; i < n; i += 1) {
      const endpoint = `${APPLE}${name}${String(i).padStart(2, '0')}`;
      made.push(await makeDevice({ account, endpoint, authAt: START, lastSeenAt: since + i }));
    }
    return made;
  }

  it('gains nothing by 20 devices that were there before a new phone of the person', async () => {
    const [first] = await came('thief', 20, TEST_EPOCH);
    await came('victim', 1, TEST_EPOCH + HOUR / 2);
    // The new phone hears of one more device, and then of the new password.
    await signIn();
    const heard = await runs(6, 'victim');
    expect(heard.map(({ e }) => e)).toEqual(['device.signin']);
    newPassword();
    const body = { idToken: await token() };
    expect((await post('/api/auth/password-changed', body, first?.cookie)).status).toBe(200);
    const sent = await runs(12, 'victim', 6);
    expect(sent.map(({ e }) => e)).toEqual(['password.changed']);
  }, 120_000);

  it('gains nothing by 20 devices that came after 20 phones of the person', async () => {
    await came('victim', 20, TEST_EPOCH);
    const theirs = await came('thief', 20, TEST_EPOCH + HOUR / 2);
    newPassword();
    const body = { idToken: await token() };
    const last = theirs.at(-1)?.cookie;
    expect((await post('/api/auth/password-changed', body, last)).status).toBe(200);
    const sent = await runs(6, 'victim');
    expect(sent.map(({ to }) => to)).toEqual(
      Array.from({ length: 10 }, (_, i) => `victim${String(i).padStart(2, '0')}`),
    );
    expect(Math.max(...minutesOf(sent))).toBe(1);
  }, 120_000);

  it('gains nothing by addresses that fail whenever they are tried', async () => {
    const names = await phones(7);
    newPassword();
    let cookie = await signIn();
    // Three more devices with such an address, and a new password for each, which tells the one before.
    for (let i = 0; i < 3; i += 1) {
      await subscribe(cookie, `thief-fails${i}`);
      newPassword();
      cookie = await signIn();
    }
    // Each was tried once by now, and two of them are due again.
    expect(minutesOf(await runs(6, 'thief'))).toEqual([2, 3, 4, 5]);
    // The phones of the person are back, put in as they are after a reset, and the password changes again.
    for (const name of names) await makeDevice({ account, epoch: 5, endpoint: `${APPLE}${name}` });
    newPassword();
    await signIn();
    const sent = await runs(8, 'victim', 6);
    expect(sent.map(({ minute, e }) => [minute, e])).toEqual(
      [6, 6, 6, 6, 6, 7, 7].map((minute) => [minute, 'password.changed']),
    );
  }, 120_000);

  it('can make an alert that goes first only after another device signed in', async () => {
    await phones(1);
    const front = async (): Promise<number> =>
      (await rowsOf('jobs')).filter(({ rank }) => rank === 0).length;
    /** Changes the password in the app, and gives the new cookie of the device. */
    const change = async (cookie: string): Promise<string> => {
      newPassword();
      const changed = await post('/api/auth/password-changed', { idToken: await token() }, cookie);
      expect(changed.status).toBe(200);
      return cookieOf(changed) as string;
    };
    newPassword();
    let cookie = await signIn();
    expect(await front()).toBe(1);
    // Nobody else is signed in now, so nobody is there to tell.
    cookie = await change(cookie);
    cookie = await change(cookie);
    expect(await front()).toBe(1);
    await signIn();
    await change(cookie);
    expect(await front()).toBe(2);
    // So a day has no more of them than sign-ins and one, and a code that is left adds one.
    expect(CAPS.signin.n + CAPS.passkey.n + 1).toBe(41);
  });
});
