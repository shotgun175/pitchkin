import { createHash } from 'node:crypto';
import type { ErrorCode } from '@pitchkin/engine';
import { TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Enter } from '../../../src/lib/auth/api';
import { errorKey, problemOf, type AuthCode } from '../../../src/lib/auth/errors';
import { firebaseClient } from '../../../src/lib/auth/firebase';
import { PasswordSignup } from '../../../src/lib/auth/signup';
import type { UnseenCodes } from '../../../src/lib/db/settings';
import type { Lock } from '../../../src/lib/sync';
import { FakeSettings, FakeSignups } from './fakes';
import { CONFIG, FakeGoogle, refuse, subjectOf } from './google';
import { FakeWeb, type Answer } from './web';

const EMAIL = 'ana@example.com';
const PASSWORD = 'four words nobody knows';
const INVITE = { id: 'invite-1', secret: 'the-secret-of-the-link' };
const INPUT = { invite: INVITE, name: 'Ana', email: EMAIL, password: PASSWORD };
const CODES = Array.from({ length: 10 }, (_, i) => `CODE-${i}`);
/** What the phone notes of this sign-up while its codes were not seen. */
const NOTE: UnseenCodes = {
  by: 'password',
  invite: INVITE.id,
  key: 'uid-1',
  account: null,
  at: TEST_EPOCH,
};
const NOTED = [NOTE];
const DONE = {
  account: { id: 'a', name: 'Ana' },
  fresh: true,
  me: { account: 'a', tag: 't' },
  codes: CODES,
};

let clock: TestClock;
let web: FakeWeb;
let google: FakeGoogle;
let signups: FakeSignups;
let settings: FakeSettings;
/** What our own server says to a sign-up, in this order; the last one stays. */
let says: Answer[];
let enter: Enter;
/** Whether no sign-out waits, or it could be finished. */
let isFree: boolean;

beforeEach(() => {
  clock = testClock(TEST_EPOCH);
  google = new FakeGoogle();
  signups = new FakeSignups();
  settings = new FakeSettings();
  says = [{ json: DONE }];
  enter = (ask) => ask();
  isFree = true;
  web = new FakeWeb().install();
  web.answer = (r) => {
    const answer = google.answer(r);
    if (answer !== null) return answer;
    if (r.url === '/api/auth/pwned-range') return { json: { range: null } };
    return (says.length > 1 ? says.shift() : says[0]) ?? new Error('no answer');
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const no = (code: ErrorCode, more: object = {}): Answer => ({
  status: 409,
  json: { code, ...more },
});
const FAMILY = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466}';
const LOST = new TypeError('failed');

/** One lock for all the tabs of the phone. */
let last: Promise<unknown> = Promise.resolve();
const lock: Lock = {
  run: (_, fn) => {
    const mine = last.then(fn);
    last = mine.catch(() => undefined);
    return mine;
  },
};
/** Opens the sign-up anew, as after a restart or in another tab. */
const open = (): PasswordSignup =>
  new PasswordSignup({
    enter: (ask, ids) => enter(ask, ids),
    firebase: firebaseClient(CONFIG, web.fetch),
    finishSignOut: () => Promise.resolve(isFree),
    state: () => signups,
    settings: () => settings,
    clock,
    locale: () => 'en-XA',
    lock,
  });
const verify = (more: object = {}): object => ({
  at: 'verify',
  email: EMAIL,
  needsPassword: false,
  ...more,
});
const problem = (code: AuthCode): object => ({ problem: { key: errorKey(code) } });
const stopped = (code: AuthCode, go: 'signin' | 'home' | null = null): object => ({
  at: 'stopped',
  go,
  ...problem(code),
});
/** The requests to an address that ends so. */
const to = (end: string): string[] =>
  web.sent.filter(({ url }) => (url.split('?')[0] ?? '').endsWith(end)).map(({ body }) => body);
/** Starts a sign-up whose email was confirmed. */
async function confirmed(): Promise<PasswordSignup> {
  const signup = open();
  await signup.start(INPUT);
  google.confirm(EMAIL);
  return signup;
}

describe('the start of a sign-up', () => {
  it('makes a login, keeps the state and sends the email', async () => {
    expect(await open().start(INPUT)).toEqual(verify());
    expect(signups.kept).toEqual({
      ...{ invite: INVITE, name: 'Ana', email: EMAIL, uid: 'uid-1', step: 'verify' },
      ...{ made: true, sent: false, startedAt: TEST_EPOCH },
    });
    expect(google.mails).toEqual([{ email: EMAIL, locale: 'en-XA' }]);
    expect(to('/signup')).toEqual([]);
  });

  it('takes spaces off the ends of the email, and none off the password', async () => {
    await open().start({ ...INPUT, email: ` ${EMAIL} `, password: ` ${PASSWORD} ` });
    expect(google.users.get(EMAIL)?.password).toBe(` ${PASSWORD} `);
    expect(signups.kept?.email).toBe(EMAIL);
  });

  it.each<[string, Partial<typeof INPUT>, AuthCode]>([
    ['a short password', { password: 'x'.repeat(14) }, 'short'],
    ['a long password', { password: 'x'.repeat(4_097) }, 'long'],
    ['no name', { name: ' \u200b ' }, 'name_invalid'],
    ['a long name', { name: 'x'.repeat(41) }, 'name_invalid'],
    // Thirty letters to the eye, and more bytes than the server takes.
    ['a name of families', { name: FAMILY.repeat(30) }, 'name_invalid'],
  ])('sends nothing with %s', async (_, input, code) => {
    expect(await open().start({ ...INPUT, ...input })).toMatchObject(stopped(code));
    expect(web.sent).toEqual([]);
    expect(signups.kept).toBeNull();
  });

  it('makes no login with a password that leaked', async () => {
    const sum = createHash('sha1').update(PASSWORD).digest('hex').toUpperCase();
    const { answer } = web;
    web.answer = (r) =>
      r.url === '/api/auth/pwned-range' ? { json: { range: `${sum.slice(5)}:2` } } : answer(r);
    expect(await open().start(INPUT)).toMatchObject(stopped('breached'));
    expect(web.sent.map(({ url }) => url)).toEqual(['/api/auth/pwned-range']);
    expect(google.users.size).toBe(0);
  });

  it('goes on with a login that is there, which this sign-up did not make', async () => {
    google.add(EMAIL, PASSWORD);
    expect(await open().start(INPUT)).toEqual(verify());
    expect(signups.kept).toMatchObject({ made: false, sent: false, uid: 'uid-1' });
    expect(google.mails).toHaveLength(1);
  });

  it('ends when the email belongs to another password', async () => {
    google.add(EMAIL, 'some other words of somebody');
    // The email goes along for the button that resets the password.
    expect(await open().start(INPUT)).toEqual({
      ...{ at: 'stopped', go: 'reset', email: EMAIL },
      problem: problemOf('email_exists'),
    });
    expect(signups.kept).toBeNull();
    expect(google.mails).toEqual([]);
  });

  it.each<[string, string, Answer, AuthCode]>([
    ['the email is none', 'signUp', refuse('INVALID_EMAIL'), 'bad_email'],
    ['the service wants a better password', 'signUp', refuse('WEAK_PASSWORD'), 'weak_password'],
    ['the network is away', 'signUp', LOST, 'firebase_offline'],
  ])('ends when %s', async (_, call, answer, code) => {
    google.instead = { [call]: answer };
    expect(await open().start(INPUT)).toMatchObject(stopped(code));
    expect(signups.kept).toBeNull();
  });

  it('ends when the login is there and nobody can say whose', async () => {
    google.add(EMAIL, PASSWORD);
    google.instead = { signInWithPassword: LOST };
    expect(await open().start(INPUT)).toMatchObject(stopped('firebase_offline'));
  });

  it('is kept when the email could not be sent', async () => {
    google.instead = { sendOobCode: refuse('QUOTA_EXCEEDED : Exceeded') };
    expect(await open().start(INPUT)).toMatchObject(verify(problem('mail_paused')));
    expect(signups.kept).not.toBeNull();
  });

  it('takes the login back that it made when the phone has no room to remember it', async () => {
    signups.isFull = true;
    expect(await open().start(INPUT)).toMatchObject(stopped('busy'));
    expect(google.deleted).toEqual(['uid-1']);
    google.add(EMAIL, PASSWORD);
    expect(await open().start(INPUT)).toMatchObject(stopped('busy'));
    expect(google.deleted).toEqual(['uid-1']);
  });
});

describe('a sign-up that waits for the email', () => {
  it('asks for the password after a restart, and sends nothing', async () => {
    expect(await open().resume()).toBeNull();
    const first = open();
    await first.start(INPUT);
    const { length } = web.sent;
    expect(await first.resume()).toEqual(verify());
    const again = open();
    expect(await again.resume()).toEqual(verify({ needsPassword: true }));
    expect(await again.tapped()).toEqual(verify({ needsPassword: true }));
    // Nothing can be sent without the login, and the person hears what is missing.
    expect(await again.resend()).toMatchObject(
      verify({ needsPassword: true, ...problem('login_gone') }),
    );
    expect(web.sent).toHaveLength(length);
  });

  it('goes on after a restart with the password', async () => {
    await confirmed();
    const again = open();
    expect(await again.tapped('not the words of this one')).toMatchObject(
      verify({ needsPassword: true, ...problem('wrong_login') }),
    );
    expect(await again.tapped(PASSWORD)).toMatchObject({ at: 'done', codes: CODES });
  });

  it('says so when the link was not tapped', async () => {
    const signup = open();
    await signup.start(INPUT);
    expect(await signup.tapped()).toMatchObject(verify(problem('unconfirmed')));
    expect(to('/signup')).toEqual([]);
    google.confirm(EMAIL);
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
  });

  it('asks for the password when the login has run out', async () => {
    const signup = await confirmed();
    google.instead = { token: refuse('TOKEN_EXPIRED') };
    expect(await signup.tapped()).toMatchObject(
      verify({ needsPassword: true, ...problem('login_gone') }),
    );
    expect(await signup.tapped(PASSWORD)).toMatchObject({ at: 'done', codes: CODES });
  });

  it('uses a password that came along when the login has run out', async () => {
    const signup = await confirmed();
    google.instead = { token: refuse('TOKEN_EXPIRED') };
    expect(await signup.tapped(PASSWORD)).toMatchObject({ at: 'done', codes: CODES });
  });

  it('keeps the login while the service is away', async () => {
    const signup = await confirmed();
    google.instead = { token: LOST };
    expect(await signup.tapped()).toMatchObject(verify(problem('firebase_offline')));
    google.instead = {};
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
  });

  it('no longer counts a login as its own when the email got a new one', async () => {
    await confirmed();
    google.users.clear();
    google.add(EMAIL, PASSWORD, true);
    says = [no('invite_invalid')];
    await open().tapped(PASSWORD);
    expect(google.deleted).toEqual([]);
    expect(signups.written.at(-1)).toContain('"uid":"uid-2"');
  });

  it('does not use its login for the sign-up that another tab began', async () => {
    const signup = await confirmed();
    await open().start({ ...INPUT, email: 'mom@example.com' });
    expect(await signup.tapped()).toEqual(
      verify({ email: 'mom@example.com', needsPassword: true }),
    );
    expect(to('/signup')).toEqual([]);
  });

  it('is over when another tab finished it', async () => {
    const signup = await confirmed();
    await open().tapped(PASSWORD);
    expect(await signup.tapped()).toMatchObject(stopped('over'));
    expect(await signup.resend()).toMatchObject(stopped('over'));
  });
});

describe('the email', () => {
  it('is sent again once a minute at most', async () => {
    const signup = open();
    await signup.start(INPUT);
    clock.advance(59_999);
    expect(await signup.resend()).toEqual(verify({ wait: 1 }));
    expect(google.mails).toHaveLength(1);
    clock.advance(1);
    expect(await signup.resend()).toEqual(verify());
    expect(await signup.resend()).toEqual(verify({ wait: 60 }));
    expect(google.mails).toHaveLength(2);
    // A clock that is set back must not hold it back for hours.
    clock.advance(-3_600_000);
    await signup.resend();
    expect(google.mails).toHaveLength(3);
  });

  it('can be asked for at once when it did not leave', async () => {
    google.instead = { sendOobCode: LOST };
    const signup = open();
    expect(await signup.start(INPUT)).toMatchObject(verify(problem('firebase_offline')));
    google.instead = {};
    expect(await signup.resend()).toEqual(verify());
    expect(google.mails).toHaveLength(1);
  });

  it('is asked for with a new token when the old one has run out', async () => {
    const signup = open();
    await signup.start(INPUT);
    clock.advance(3_600_000);
    const { answer } = web;
    let refused = 0;
    web.answer = (r) => {
      if (!r.url.includes('sendOobCode') || refused > 0) return answer(r);
      refused += 1;
      return refuse('TOKEN_EXPIRED');
    };
    expect(await signup.resend()).toEqual(verify());
    expect(google.mails).toHaveLength(2);
    google.instead = { sendOobCode: refuse('TOKEN_EXPIRED'), token: refuse('TOKEN_EXPIRED') };
    clock.advance(60_000);
    expect(await signup.resend()).toMatchObject(
      verify({ needsPassword: true, ...problem('login_gone') }),
    );
  });
});

describe('the end of a sign-up', () => {
  it('gives the codes once, and forgets all else', async () => {
    const signup = await confirmed();
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
    const [body = ''] = to('/api/auth/signup');
    const sent = JSON.parse(body) as { idToken: string };
    expect(sent).toEqual({
      ...{ invite: INVITE, displayName: 'Ana', locale: 'en-XA', idToken: sent.idToken },
    });
    expect(subjectOf(sent.idToken)).toBe('uid-1');
    expect(signups.kept).toBeNull();
    // Until the person has seen them.
    expect(settings.now.codesUnseen).toEqual([{ ...NOTE, account: 'a' }]);
    expect(JSON.stringify(signup)).not.toContain('refresh:');
  });

  it('takes a password that is typed while a look without one is under way', async () => {
    await confirmed();
    const again = open();
    const [first, second] = await Promise.all([again.tapped(), again.tapped(PASSWORD)]);
    expect(first).toEqual(verify({ needsPassword: true }));
    expect(second).toMatchObject({ at: 'done', codes: CODES });
  });

  it('gives the codes also to a password that is not needed any more', async () => {
    const signup = await confirmed();
    const both = await Promise.all([signup.tapped(), signup.tapped(PASSWORD)]);
    expect(both).toMatchObject([
      { at: 'done', codes: CODES },
      { at: 'done', codes: CODES },
    ]);
    expect(to('/api/auth/signup')).toHaveLength(1);
  });

  it('is the same for two taps at once', async () => {
    const signup = await confirmed();
    const both = await Promise.all([signup.tapped(), signup.tapped()]);
    expect(both).toMatchObject([
      { at: 'done', codes: CODES },
      { at: 'done', codes: CODES },
    ]);
    expect(to('/api/auth/signup')).toHaveLength(1);
  });

  it('notes on the disk that it was sent before it is', async () => {
    const signup = await confirmed();
    let seen: unknown;
    enter = async (ask) => {
      expect(signups.kept?.sent).toBe(false);
      return ask();
    };
    const { answer } = web;
    web.answer = (r) => {
      if (r.url === '/api/auth/signup') seen = [signups.kept?.sent, settings.now.codesUnseen];
      return answer(r);
    };
    await signup.tapped();
    expect(seen).toEqual([true, NOTED]);
  });

  it('is not sent when the phone cannot note that', async () => {
    const signup = await confirmed();
    signups.isFull = true;
    expect(await signup.tapped()).toMatchObject(verify(problem('busy')));
    expect(to('/api/auth/signup')).toEqual([]);
  });

  it.each<[string, string | null]>([
    ['was canceled', null],
    ['belongs to another login', 'uid-2'],
  ])('is not sent when it %s while the app was busy', async (_, uid) => {
    const signup = await confirmed();
    enter = async (ask) => {
      signups.kept = signups.kept && uid !== null ? { ...signups.kept, uid } : null;
      return ask();
    };
    await signup.tapped();
    expect(to('/api/auth/signup')).toEqual([]);
    expect(signups.kept?.sent ?? null).toBe(uid === null ? null : false);
  });

  it('gives the codes also when the phone could not store who came', async () => {
    const signup = await confirmed();
    enter = async (ask) => {
      await ask();
      throw new Error('no room');
    };
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
  });

  it('tries a new token once when the first was refused', async () => {
    const signup = await confirmed();
    says = [no('token_invalid'), { json: DONE }];
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
    const tokens = to('/api/auth/signup').map(
      (body) => (JSON.parse(body) as { idToken: string }).idToken,
    );
    expect(new Set(tokens).size).toBe(2);
  });

  it('says so when the second was refused too', async () => {
    const signup = await confirmed();
    // A third would work, and is not sent.
    says = [no('token_invalid'), no('token_invalid'), { json: DONE }];
    // There is no field for a password, and the server says the same when it cannot check any token.
    expect(await signup.tapped()).toEqual(verify({ problem: problemOf('busy') }));
    expect(to('/api/auth/signup')).toHaveLength(2);
    expect(signups.kept?.sent).toBe(false);
  });

  it.each<[Answer, AuthCode, boolean]>([
    [no('busy'), 'busy', false],
    [no('upstream_unavailable'), 'upstream_unavailable', false],
    [no('rate_limited'), 'rate_limited', false],
    [LOST, 'offline', true],
    [{ status: 500, text: 'x', type: 'text/html' }, 'blocked', true],
    [no('internal'), 'internal', true],
    [no('quota_exhausted'), 'quota_exhausted', true],
    // It proves nothing by itself, so it counts as sent.
    [no('maintenance'), 'maintenance', true],
    [no('name_invalid'), 'name_invalid', true],
  ])('keeps everything after %j', async (answer, code, isSent) => {
    const signup = await confirmed();
    says = [answer];
    expect(await signup.tapped()).toMatchObject(verify(problem(code)));
    expect(signups.kept).toMatchObject({ sent: isSent, made: true });
    says = [{ json: DONE }];
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
    expect(google.deleted).toEqual([]);
  });

  it('names the time to wait', async () => {
    const signup = await confirmed();
    says = [no('rate_limited', { retry_after: 120 })];
    expect(await signup.tapped()).toMatchObject({
      problem: { key: errorKey('rate_limited'), args: { unit: 'minutes', n: 2 } },
    });
  });

  it.each<ErrorCode>(['busy', 'token_invalid', 'rate_limited', 'upstream_unavailable'])(
    'stays sent when an answer was lost before a %s',
    async (code) => {
      const signup = await confirmed();
      says = [LOST];
      await signup.tapped();
      says = [no(code)];
      await signup.tapped();
      expect(signups.kept?.sent).toBe(true);
      expect(settings.now.codesUnseen).toEqual(NOTED);
      says = [no('invite_invalid')];
      expect(await signup.tapped()).toMatchObject(stopped('may_exist', 'signin'));
      expect(google.deleted).toEqual([]);
    },
  );

  it('is refused by the app itself without a trace', async () => {
    const signup = await confirmed();
    enter = (() => Promise.resolve({ ok: false, code: 'signing_out' })) as unknown as Enter;
    expect(await signup.tapped()).toMatchObject(verify(problem('signing_out')));
    expect(signups.kept?.sent).toBe(false);
    expect(settings.now.codesUnseen).toEqual([]);
  });

  it.each<[ErrorCode, object, AuthCode]>([
    ['invite_invalid', {}, 'invite_invalid'],
    ['forbidden', {}, 'passkey_only'],
    ['rejected', { details: { reason: 'kind_not_supported' } }, 'bound'],
  ])('deletes the login that it made for nothing after %s', async (code, more, key) => {
    const signup = await confirmed();
    says = [no(code, more)];
    expect(await signup.tapped()).toMatchObject(stopped(key));
    // The same token that the server refused the invite with.
    const [tried = ''] = to('/api/auth/signup');
    expect(to('accounts:delete').map((body) => JSON.parse(body) as unknown)).toEqual([
      { idToken: (JSON.parse(tried) as { idToken: string }).idToken },
    ]);
    expect(google.deleted).toEqual(['uid-1']);
    expect(signups.kept).toBeNull();
    expect(settings.now.codesUnseen).toEqual([]);
  });

  it.each<[ErrorCode, object, AuthCode, 'signin' | null]>([
    ['invite_invalid', {}, 'may_exist', 'signin'],
    ['forbidden', {}, 'passkey_only', null],
    ['rejected', { details: { reason: 'kind_not_supported' } }, 'bound', null],
  ])('deletes no login that was there before, after %s', async (code, more, key, go) => {
    google.add(EMAIL, PASSWORD, true);
    const signup = open();
    await signup.start(INPUT);
    says = [no(code, more)];
    expect(await signup.tapped()).toMatchObject(stopped(key, go));
    expect(google.deleted).toEqual([]);
    expect(signups.kept).toBeNull();
  });

  it.each<[ErrorCode, AuthCode, 'signin' | 'home' | null]>([
    ['conflict', 'may_exist', 'signin'],
    ['already_signed_in', 'already_signed_in', 'home'],
    ['account_deactivated', 'account_deactivated', null],
  ])('deletes nothing at the service after %s', async (code, key, go) => {
    const signup = await confirmed();
    says = [no(code)];
    expect(await signup.tapped()).toMatchObject(stopped(key, go));
    expect(google.deleted).toEqual([]);
    expect(signups.kept).toBeNull();
    expect(JSON.stringify(signup)).not.toContain('refresh:');
  });

  it.each<[string, Answer]>([
    ['another reason', no('rejected', { details: { reason: 'invalid' } })],
    ['no reason', no('rejected')],
  ])('keeps everything after a rejection for %s', async (_, answer) => {
    const signup = await confirmed();
    says = [answer];
    expect(await signup.tapped()).toMatchObject(verify(problem('rejected')));
    expect(google.deleted).toEqual([]);
    expect(signups.kept).not.toBeNull();
  });

  it.each<['passkey' | 'password', AuthCode]>([
    ['passkey', 'signup_unsure'],
    ['password', 'password_unsure'],
  ])('leads to the sign-in when one by %s may have used the invite', async (by, code) => {
    const lost = { ...NOTE, by, key: 'another' };
    settings.now.codesUnseen = [lost];
    const signup = await confirmed();
    says = [no('invite_invalid')];
    expect(await signup.tapped()).toMatchObject(stopped(code, 'signin'));
    // The new login has no account all the same.
    expect(google.deleted).toEqual(['uid-1']);
    expect(settings.now.codesUnseen).toEqual([lost]);
  });

  it('does not take a sign-up with another invite for that', async () => {
    settings.now.codesUnseen = [{ ...NOTE, by: 'passkey', invite: 'invite-2' }];
    const signup = await confirmed();
    says = [no('invite_invalid')];
    expect(await signup.tapped()).toMatchObject(stopped('invite_invalid'));
  });

  it('leads to the sign-in when it had worked and the answer was lost', async () => {
    const signup = await confirmed();
    says = [LOST];
    expect(await signup.tapped()).toMatchObject(verify(problem('offline')));
    says = [no('conflict')];
    expect(await signup.tapped()).toMatchObject(stopped('may_exist', 'signin'));
    expect(settings.now.codesUnseen).toEqual(NOTED);
  });
});

describe('a sign-up that is canceled', () => {
  it('takes the login back that it made', async () => {
    const signup = open();
    await signup.start(INPUT);
    await signup.cancel();
    expect(google.deleted).toEqual(['uid-1']);
    expect(signups.kept).toBeNull();
    expect(JSON.stringify(signup)).not.toContain('refresh:');
  });

  it.each<[string, () => Promise<PasswordSignup>]>([
    ['whose email was confirmed by now', confirmed],
    [
      'of a login that was there before',
      async () => {
        google.add(EMAIL, PASSWORD);
        const signup = open();
        await signup.start(INPUT);
        return signup;
      },
    ],
    [
      'that was sent by another tab',
      async () => {
        const signup = open();
        await signup.start(INPUT);
        if (signups.kept !== null) signups.kept.sent = true;
        return signup;
      },
    ],
    [
      'after a restart, without a token',
      async () => {
        await open().start(INPUT);
        return open();
      },
    ],
    [
      'while the service does not answer',
      async () => {
        const signup = open();
        await signup.start(INPUT);
        google.instead = { token: LOST };
        return signup;
      },
    ],
    [
      'in a tab that holds the login of another one',
      async () => {
        const signup = open();
        await signup.start(INPUT);
        await open().start({ ...INPUT, email: 'mom@example.com' });
        return signup;
      },
    ],
  ])('deletes no login %s', async (_, make) => {
    const signup = await make();
    await signup.cancel();
    expect(google.deleted).toEqual([]);
    expect(signups.kept).toBeNull();
  });

  it('can be canceled when there is none', async () => {
    await open().cancel();
    expect(web.sent).toEqual([]);
  });
});

/** A sign-up on ports of which some are others. */
const openWith = (more: Partial<ConstructorParameters<typeof PasswordSignup>[0]>): PasswordSignup =>
  new PasswordSignup({ ...open()['p'], ...more });

describe('while a sign-out waits', () => {
  it('no login is made', async () => {
    isFree = false;
    expect(await open().start(INPUT)).toMatchObject(stopped('signing_out'));
    expect(web.sent).toEqual([]);
  });

  it('a new sign-up is not told with the email of the last one', async () => {
    const signup = open();
    await signup.start(INPUT);
    isFree = false;
    expect(await signup.start({ ...INPUT, email: 'mom@example.com' })).toMatchObject(
      stopped('signing_out'),
    );
  });

  it('nothing is sent for the sign-up that waits, and it stays', async () => {
    const signup = await confirmed();
    const { length } = web.sent;
    isFree = false;
    expect(await signup.tapped()).toMatchObject(verify(problem('signing_out')));
    expect(await open().tapped(PASSWORD)).toMatchObject(stopped('signing_out'));
    expect(web.sent).toHaveLength(length);
    isFree = true;
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
  });

  it('it is finished before the stores are asked for, which are others then', async () => {
    const old = signups;
    old.isFull = true;
    const signup = openWith({
      finishSignOut: () => {
        signups = new FakeSignups();
        settings = new FakeSettings();
        return Promise.resolve(true);
      },
    });
    expect(await signup.start(INPUT)).toEqual(verify());
    expect(old.written).toEqual([]);
    expect(google.deleted).toEqual([]);
  });

  it('that cannot be asked about counts as one that waits', async () => {
    const signup = openWith({ finishSignOut: () => Promise.reject(new Error('gone')) });
    expect(await signup.start(INPUT)).toMatchObject(stopped('signing_out'));
  });
});

describe('a page that opens while a sign-out waits', () => {
  it('finds no sign-up, and says nothing of an error', async () => {
    await open().start(INPUT);
    isFree = false;
    const gone = (): never => {
      throw new Error('not_ready');
    };
    expect(await openWith({ state: gone }).resume()).toBeNull();
    isFree = true;
    expect(await open().resume()).toEqual(verify({ needsPassword: true }));
  });
});

describe('in an app that is broken', () => {
  const gone = (): never => {
    throw new Error('not_ready');
  };

  it('every step has an answer, and no login is made', async () => {
    const signup = openWith({ state: gone, settings: gone });
    for (const step of [signup.start(INPUT), signup.resume(), signup.tapped(), signup.resend()])
      expect(await step).toMatchObject(stopped('busy'));
    expect(web.sent).toEqual([]);
  });

  it('a sign-up that is shown stays', async () => {
    let state = (): FakeSignups => signups;
    const signup = openWith({ state: () => state() });
    await signup.start(INPUT);
    state = gone;
    expect(await signup.tapped()).toMatchObject(verify(problem('busy')));
    state = () => signups;
    google.confirm(EMAIL);
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
  });

  it('that lets nobody in says so, and nothing is sent', async () => {
    const signup = await confirmed();
    enter = gone;
    expect(await signup.tapped()).toMatchObject(verify(problem('busy')));
    expect(to('/api/auth/signup')).toEqual([]);
  });
});
