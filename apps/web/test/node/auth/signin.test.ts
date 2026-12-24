import type { ErrorCode } from '@pitchkin/engine';
import { TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Enter } from '../../../src/lib/auth/api';
import { errorKey, type AuthCode } from '../../../src/lib/auth/errors';
import { firebaseClient } from '../../../src/lib/auth/firebase';
import { PasswordSignIn, recoverySignIn } from '../../../src/lib/auth/signin';
import { FakeSignups } from './fakes';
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

beforeEach(() => {
  clock = testClock(TEST_EPOCH);
  google = new FakeGoogle();
  google.add(EMAIL, PASSWORD, true);
  says = [{ json: HERE }];
  enter = (ask) => ask();
  signups = new FakeSignups();
  web = new FakeWeb().install();
  web.answer = (r) =>
    google.answer(r) ?? (says.length > 1 ? says.shift() : says[0]) ?? new Error('no answer');
  signin = new PasswordSignIn({
    enter: (ask, ids) => enter(ask, ids),
    finishSignOut: () => Promise.resolve(true),
    state: () => signups,
    lock: { run: (_, fn) => fn() },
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
    [LOST, 'offline', 'signin_unsure'],
  ])('after %j says %s', async (answer, code, text) => {
    says = [answer];
    expect(await recoverySignIn(CODE, enter, 'en')).toMatchObject(failed(code, null, text));
    // It is never sent a second time, because it works once.
    expect(web.sent).toHaveLength(1);
  });
});
