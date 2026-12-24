import type { ErrorCode } from '@pitchkin/engine';
import { TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Enter } from '../../../src/lib/auth/api';
import { errorKey, type AuthCode } from '../../../src/lib/auth/errors';
import { firebaseClient } from '../../../src/lib/auth/firebase';
import { PasswordSignIn, recoverySignIn } from '../../../src/lib/auth/signin';
import type { UnseenCodes } from '../../../src/lib/db/settings';
import type { Lock } from '../../../src/lib/sync';
import { FakeSettings, FakeSignups } from './fakes';
import { CONFIG, FakeGoogle, refuse, subjectOf } from './google';
import { FakeWeb, type Answer } from './web';

const EMAIL = 'ana@example.com';
const PASSWORD = 'four words nobody knows';
const HERE = { account: { id: 'a', name: 'Ana' }, fresh: true, me: { account: 'a', tag: 't' } };
const DONE = { ok: true, body: HERE };
const LOST = new TypeError('failed');

let clock: TestClock;
let web: FakeWeb;
let google: FakeGoogle;
/** What our own server says, in this order; the last one stays. */
let says: Answer[];
let enter: Enter;
let signin: PasswordSignIn;
let signups: FakeSignups;
let settings: FakeSettings;
let isFree: boolean;
/** The lock between the tabs. */
let lock: Lock['run'];

beforeEach(() => {
  clock = testClock(TEST_EPOCH);
  google = new FakeGoogle();
  google.add(EMAIL, PASSWORD, true);
  says = [{ json: HERE }];
  enter = (ask) => ask();
  signups = new FakeSignups();
  settings = new FakeSettings();
  isFree = true;
  lock = (_, fn) => fn();
  web = new FakeWeb().install();
  web.answer = (r) =>
    google.answer(r) ?? (says.length > 1 ? says.shift() : says[0]) ?? new Error('no answer');
  signin = new PasswordSignIn({
    enter: (ask, ids) => enter(ask, ids),
    finishSignOut: () => Promise.resolve(isFree),
    state: () => signups,
    settings: () => settings,
    lock: { run: (name, fn) => lock(name, fn) },
    firebase: firebaseClient(CONFIG, web.fetch),
    clock,
    locale: () => 'en-XA',
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const no = (code: ErrorCode, more: object = {}): Answer => ({
  status: 409,
  json: { code, ...more },
});
const failed = (code: AuthCode, next: string | null, text: AuthCode = code): object => ({
  ok: false,
  code,
  next,
  problem: { key: errorKey(text) },
});
/** The bodies that went to our own server. */
const ours = (): Record<string, string>[] =>
  web.sent
    .filter(({ url }) => url.startsWith('/api/'))
    .map(({ body }) => JSON.parse(body) as Record<string, string>);

describe('a sign-in with a password', () => {
  it('trades the login for a session, and keeps nothing of it', async () => {
    expect(await signin.signIn(` ${EMAIL} `, PASSWORD)).toEqual(DONE);
    const [body = {}] = ours();
    expect(body).toEqual({ idToken: body['idToken'], locale: 'en-XA' });
    expect(subjectOf(body['idToken'] ?? '')).toBe('uid-1');
    expect(JSON.stringify(signin)).not.toContain('refresh:');
  });

  it('says whose the sign-up was that gave the person this login', async () => {
    const lost: UnseenCodes = {
      by: 'password',
      invite: 'invite-1',
      key: 'uid-1',
      account: null,
      at: TEST_EPOCH,
    };
    const other = { ...lost, key: 'uid-2' };
    settings.now.codesUnseen = [lost, other];
    says = [no('busy'), { json: HERE }];
    await signin.signIn(EMAIL, PASSWORD);
    expect(settings.now.codesUnseen).toEqual([lost, other]);
    expect(await signin.again()).toEqual(DONE);
    expect(settings.now.codesUnseen).toEqual([{ ...lost, account: 'a' }, other]);
  });

  it.each([
    ['', PASSWORD],
    [EMAIL, ''],
  ])('asks nobody without an email or a password', async (email, password) => {
    expect(await signin.signIn(email, password)).toMatchObject(failed('wrong_login', 'password'));
    expect(web.sent).toEqual([]);
  });

  it('says the same of an unknown email and of a wrong password', async () => {
    const wrong = await signin.signIn(EMAIL, 'some other words of somebody');
    expect(wrong).toMatchObject(failed('wrong_login', 'password'));
    expect(await signin.signIn('nobody@example.com', PASSWORD)).toEqual(wrong);
    expect(ours()).toEqual([]);
  });

  it('forgets an earlier login when the next one is wrong', async () => {
    says = [no('no_account')];
    await signin.signIn(EMAIL, PASSWORD);
    await signin.signIn(EMAIL, 'some other words of somebody');
    expect(await signin.removeLogin()).toMatchObject(failed('login_gone', 'password'));
    expect(google.deleted).toEqual([]);
  });

  it('says so when the service is away', async () => {
    google.instead = { signInWithPassword: LOST };
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject(
      failed('firebase_offline', 'password'),
    );
    google.instead = { signInWithPassword: refuse('USER_DISABLED') };
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject(failed('disabled', 'password'));
  });

  it.each<[Answer, AuthCode, string | null, AuthCode?]>([
    [no('token_invalid'), 'token_invalid', 'password'],
    [no('account_deactivated'), 'account_deactivated', null],
    [no('already_signed_in'), 'already_signed_in', null],
    [no('no_account'), 'no_account', 'remove'],
    [no('busy'), 'busy', 'again'],
    [no('upstream_unavailable'), 'upstream_unavailable', 'again'],
    [no('maintenance'), 'maintenance', 'again'],
    [LOST, 'offline', 'again', 'signin_unsure'],
    [no('internal'), 'internal', 'again', 'signin_unsure'],
  ])('after %j says %s and offers %s', async (answer, code, next, text) => {
    says = [answer];
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject(failed(code, next, text));
    says = [{ json: HERE }];
    // Only where a second try can help does the phone still have the login for it.
    const second = await signin.again();
    if (next === 'again' || next === 'remove') expect(second).toEqual(DONE);
    else expect(second).toMatchObject(failed('login_gone', 'password'));
  });

  it('names the time to wait', async () => {
    says = [no('rate_limited', { retry_after: 120 })];
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject({
      next: 'again',
      problem: { args: { unit: 'minutes', n: 2 } },
    });
  });

  it('asks for the password again before the server finds the login too old', async () => {
    says = [no('busy')];
    await signin.signIn(EMAIL, PASSWORD);
    clock.advance(239_999);
    expect(await signin.again()).toMatchObject(failed('busy', 'again'));
    clock.advance(1);
    const { length } = web.sent;
    expect(await signin.again()).toMatchObject(failed('login_gone', 'password'));
    expect(web.sent).toHaveLength(length);
    expect(JSON.stringify(signin)).not.toContain('refresh:');
  });

  it('has no login any more when the page is left', async () => {
    says = [no('busy')];
    await signin.signIn(EMAIL, PASSWORD);
    signin.forget();
    expect(await signin.again()).toMatchObject(failed('login_gone', 'password'));
  });

  it.each<[string, () => void]>([
    ['is left', () => signin.forget()],
    ['asks for another sign-in', () => void signin.signIn('', '')],
  ])('sends nothing to our server when the page %s meanwhile', async (_, leave) => {
    const waiting = signin.signIn(EMAIL, PASSWORD);
    leave();
    expect(await waiting).toEqual({ ok: false, code: 'cancelled', problem: null, next: null });
    expect(web.sent).toEqual([]);
  });

  it('sends nothing to our server when the page is left before the service has answered', async () => {
    const { answer } = web;
    web.answer = (r) => {
      signin.forget();
      return answer(r);
    };
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject({ code: 'cancelled' });
    expect(ours()).toEqual([]);
    expect(JSON.stringify(signin)).not.toContain('refresh:');
  });

  it('keeps the login of the next sign-in when the last one is refused late', async () => {
    const { answer } = web;
    const late = no('token_invalid');
    says = [no('busy'), { json: HERE }];
    web.answer = async (r) => {
      if (!r.url.startsWith('/api/')) return answer(r);
      web.answer = answer;
      expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject(failed('busy', 'again'));
      return late;
    };
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject({ code: 'token_invalid' });
    expect(await signin.again()).toEqual(DONE);
  });

  it('sends nothing either when the page is left while the app is busy', async () => {
    enter = async (ask) => {
      signin.forget();
      return ask();
    };
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject({ code: 'cancelled' });
    expect(ours()).toEqual([]);
  });

  it('tells the truth when the page is left after the last request was sent', async () => {
    const { answer } = web;
    web.answer = (r) => {
      if (r.url.startsWith('/api/')) signin.forget();
      return answer(r);
    };
    expect(await signin.signIn(EMAIL, PASSWORD)).toEqual(DONE);
  });

  it('keeps two sign-ins at once apart', async () => {
    google.add('mom@example.com', PASSWORD, true);
    says = [no('no_account')];
    const [first, second] = await Promise.all([
      signin.signIn(EMAIL, PASSWORD),
      signin.signIn('mom@example.com', PASSWORD),
    ]);
    expect(first).toMatchObject({ code: 'cancelled' });
    expect(second).toMatchObject(failed('no_account', 'remove'));
    expect(ours().map(({ idToken = '' }) => subjectOf(idToken))).toEqual(['uid-2']);
    await signin.removeLogin();
    expect(google.deleted).toEqual(['uid-2']);
  });

  it('does not begin while a sign-out waits', async () => {
    isFree = false;
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject(failed('signing_out', 'password'));
    expect(web.sent).toEqual([]);
  });

  it('is refused by the app without a request', async () => {
    enter = (() => Promise.resolve({ ok: false, code: 'signing_out' })) as unknown as Enter;
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject(failed('signing_out', 'again'));
    expect(ours()).toEqual([]);
  });
});

describe('a login without an account', () => {
  it('is removed after the server has said so once more', async () => {
    says = [no('no_account')];
    await signin.signIn(EMAIL, PASSWORD);
    expect(google.deleted).toEqual([]);
    expect(await signin.removeLogin()).toBeNull();
    expect(ours()).toHaveLength(2);
    expect(google.deleted).toEqual(['uid-1']);
    expect(JSON.stringify(signin)).not.toContain('refresh:');
  });

  it('signs in when it has an account by now', async () => {
    says = [no('no_account'), { json: HERE }];
    await signin.signIn(EMAIL, PASSWORD);
    expect(await signin.removeLogin()).toEqual(DONE);
    expect(google.deleted).toEqual([]);
  });

  it.each<[Answer, AuthCode]>([
    [no('busy'), 'busy'],
    [LOST, 'offline'],
    [no('token_invalid'), 'token_invalid'],
  ])('stays when the server says %j', async (answer, code) => {
    says = [no('no_account'), answer];
    await signin.signIn(EMAIL, PASSWORD);
    expect(await signin.removeLogin()).toMatchObject({ ok: false, code });
    expect(google.deleted).toEqual([]);
  });

  it.each<Answer>([no('busy'), LOST, no('internal')])(
    'is not removed when nobody has said that it has none, only %j',
    async (answer) => {
      says = [answer, no('no_account')];
      await signin.signIn(EMAIL, PASSWORD);
      expect(await signin.removeLogin()).toMatchObject(failed('no_account', 'remove'));
      expect(google.deleted).toEqual([]);
    },
  );

  it('is gone when the answer to its removal was lost', async () => {
    says = [no('no_account')];
    await signin.signIn(EMAIL, PASSWORD);
    const { answer } = web;
    web.answer = (r) => (r.url.includes(':delete') && answer(r) && !isAgain ? LOST : answer(r));
    let isAgain = false;
    expect(await signin.removeLogin()).toMatchObject(failed('firebase_offline', 'remove'));
    isAgain = true;
    expect(await signin.removeLogin()).toBeNull();
    expect(JSON.stringify(signin)).not.toContain('refresh:');
  });

  /** A sign-up that waits on this phone, by the login it uses. */
  const waits = (uid: string) => ({
    ...{ invite: { id: 'invite-1', secret: 'of-the-link' }, name: 'Ana', email: EMAIL, uid },
    ...{ step: 'verify' as const, made: true, sent: false, startedAt: TEST_EPOCH },
  });

  it.each([
    ['uid-1', null],
    ['uid-2', 'uid-2'],
  ])('ends the sign-up that waits with it, not that of another: %s', async (uid, left) => {
    signups.kept = waits(uid);
    says = [no('no_account')];
    await signin.signIn(EMAIL, PASSWORD);
    expect(signups.kept.uid).toBe(uid);
    expect(await signin.removeLogin()).toBeNull();
    expect((await signups.get())?.uid ?? null).toBe(left);
  });

  it('is told as gone also when the phone does not answer about a sign-up', async () => {
    says = [no('no_account')];
    await signin.signIn(EMAIL, PASSWORD);
    signups.get = () => Promise.reject(new Error('gone'));
    expect(await signin.removeLogin()).toBeNull();
  });

  it('is asked about and removed with no other tab in between', async () => {
    says = [no('no_account')];
    await signin.signIn(EMAIL, PASSWORD);
    const seen: unknown[] = [];
    lock = async (name, fn) => {
      seen.push(name, ours().length);
      const answer = await fn();
      seen.push(ours().length, google.deleted.length);
      return answer;
    };
    await signin.removeLogin();
    expect(seen).toEqual(['pitchkin-signup', 1, 2, 1]);
  });

  it('says so when the service did not remove it', async () => {
    says = [no('no_account')];
    await signin.signIn(EMAIL, PASSWORD);
    google.instead = { delete: LOST };
    expect(await signin.removeLogin()).toMatchObject(failed('firebase_offline', 'remove'));
    google.instead = {};
    expect(await signin.removeLogin()).toBeNull();
  });
});

describe('a sign-in with a recovery code', () => {
  /** A code as the phone shows it, which no phone ever got. */
  const CODE = 'AAAA-BBBB-CCCC-DDDD';

  it('sends the code without what the person typed between its letters', async () => {
    expect(await recoverySignIn(' aaaa bbbb-cccc\u2013DDDD\n', enter, 'en')).toEqual(DONE);
    expect(web.sent.map(({ url }) => url)).toEqual(['/api/auth/recovery']);
    expect(ours()).toEqual([{ code: 'aaaabbbbccccDDDD', locale: 'en' }]);
  });

  it.each(['', ' - ', 'x'.repeat(41)])('asks nobody about %j', async (code) => {
    expect(await recoverySignIn(code, enter, 'en')).toMatchObject(failed('code_invalid', null));
    expect(web.sent).toEqual([]);
  });

  it.each<[Answer, AuthCode, AuthCode?]>([
    [no('code_invalid'), 'code_invalid'],
    [no('rate_limited'), 'rate_limited'],
    [LOST, 'offline', 'recovery_unsure'],
  ])('after %j says %s', async (answer, code, text) => {
    says = [answer];
    expect(await recoverySignIn(CODE, enter, 'en')).toMatchObject(failed(code, null, text));
    // It is never sent a second time, because it works once.
    expect(web.sent).toHaveLength(1);
  });
});
