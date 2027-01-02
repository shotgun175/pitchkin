import { beforeEach, describe, expect, it } from 'vitest';
import { emailVerified, firebaseClient, type FirebaseClient } from '../../../src/lib/auth/firebase';
import { FakeWeb, tokenOf } from './web';

const CONFIG = {
  key: 'a key&more',
  identity: 'https://identity.example.com/v1',
  token: 'https://token.example.com/v1',
};
const EMAIL = 'ana@example.com';
const PASSWORD = 'four words nobody knows';

let web: FakeWeb;
let client: FirebaseClient;
beforeEach(() => {
  web = new FakeWeb();
  client = firebaseClient(CONFIG, web.fetch);
});

/** Every call, with the start of its address and what it sends. */
const CALLS: [string, () => Promise<unknown>, string, unknown][] = [
  [
    'signUp',
    () => client.signUp(EMAIL, PASSWORD),
    'https://identity.example.com/v1/accounts:signUp',
    { email: EMAIL, password: PASSWORD, returnSecureToken: true },
  ],
  [
    'signIn',
    () => client.signIn(EMAIL, PASSWORD),
    'https://identity.example.com/v1/accounts:signInWithPassword',
    { email: EMAIL, password: PASSWORD, returnSecureToken: true },
  ],
  [
    'sendVerification',
    () => client.sendVerification('token-1', 'es'),
    'https://identity.example.com/v1/accounts:sendOobCode',
    { requestType: 'VERIFY_EMAIL', idToken: 'token-1' },
  ],
  [
    'remove',
    () => client.remove('token-1'),
    'https://identity.example.com/v1/accounts:delete',
    { idToken: 'token-1' },
  ],
  [
    'refresh',
    () => client.refresh('refresh-1'),
    'https://token.example.com/v1/token',
    { grant_type: 'refresh_token', refresh_token: 'refresh-1' },
  ],
];

describe('a call to the sign-in service', () => {
  it.each(CALLS)('%s goes to its address with nothing but what it needs', async (...row) => {
    const [name, send, url, body] = row;
    web.answer = () => ({ json: {} });
    await send();
    expect(web.sent).toHaveLength(1);
    const [{ url: to, init, body: text } = { url: '', init: {}, body: '' }] = web.sent;
    // What the person typed is never in an address, which others keep in their logs.
    expect(to).toBe(`${url}?key=a%20key%26more`);
    expect(
      name === 'refresh' ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text),
    ).toEqual(body);
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'strict-origin',
      cache: 'no-store',
      redirect: 'error',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toEqual({
      'Content-Type': name === 'refresh' ? 'application/x-www-form-urlencoded' : 'application/json',
      ...(name === 'sendVerification' ? { 'X-Firebase-Locale': 'es' } : {}),
    });
  });

  it.each(CALLS)('%s sends nothing without a key', async (_, send) => {
    client = firebaseClient({ ...CONFIG, key: '' }, web.fetch);
    expect(await send()).toEqual({ ok: false, code: 'firebase_off' });
    expect(web.sent).toEqual([]);
  });

  it('gives the login', async () => {
    const value = { idToken: 'token-1', refreshToken: 'refresh-1', uid: 'uid-1' };
    web.answer = () => ({ json: { ...value, localId: 'uid-1', email: EMAIL } });
    expect(await client.signUp(EMAIL, PASSWORD)).toEqual({ ok: true, value });
    expect(await client.signIn(EMAIL, PASSWORD)).toEqual({ ok: true, value });
    web.answer = () => ({
      json: { id_token: 'token-1', refresh_token: 'refresh-1', user_id: 'uid-1' },
    });
    expect(await client.refresh('refresh-0')).toEqual({ ok: true, value });
    web.answer = () => ({ json: {} });
    expect(await client.sendVerification('token-1', 'en')).toEqual({ ok: true, value: true });
    expect(await client.remove('token-1')).toEqual({ ok: true, value: true });
  });

  it('is not taken for a login when a part of it is missing', async () => {
    const all = { idToken: 'token-1', refreshToken: 'refresh-1', localId: 'uid-1' };
    for (const name of Object.keys(all)) {
      web.answer = () => ({ json: { ...all, [name]: undefined } });
      expect(await client.signIn(EMAIL, PASSWORD)).toEqual({ ok: false, code: 'firebase_other' });
    }
  });
});

describe('a refusal of the sign-in service', () => {
  const refuses = (message: string, status = 400): void => {
    web.answer = () => ({ status, json: { error: { code: status, message } } });
  };

  it.each([
    ['EMAIL_EXISTS', 'email_exists'],
    ['INVALID_LOGIN_CREDENTIALS', 'wrong_login'],
    ['INVALID_PASSWORD', 'wrong_login'],
    ['EMAIL_NOT_FOUND', 'wrong_login'],
    ['INVALID_EMAIL', 'wrong_login'],
    ['WEAK_PASSWORD : Password should be at least 6 characters', 'weak_password'],
    ['PASSWORD_DOES_NOT_MEET_REQUIREMENTS : Missing password requirements: []', 'weak_password'],
    ['TOO_MANY_ATTEMPTS_TRY_LATER : Access was disabled for now', 'too_many'],
    ['TOO_MANY_ATTEMPTS_TRY_LATER: Access was disabled for now', 'too_many'],
    ['QUOTA_EXCEEDED : Exceeded quota for sending email.', 'too_many'],
    ['RESOURCE_EXHAUSTED', 'too_many'],
    ['USER_DISABLED', 'disabled'],
    ['TOKEN_EXPIRED', 'login_gone'],
    ['INVALID_REFRESH_TOKEN', 'login_gone'],
    ['USER_NOT_FOUND', 'login_gone'],
    ['INVALID_ID_TOKEN', 'login_gone'],
    ['CREDENTIAL_TOO_OLD_LOGIN_AGAIN', 'login_gone'],
    ['OPERATION_NOT_ALLOWED', 'firebase_other'],
    ['constructor', 'firebase_other'],
  ])('%s', async (message, code) => {
    refuses(message);
    expect(await client.signIn(EMAIL, PASSWORD)).toEqual({ ok: false, code });
    expect(await client.refresh('refresh-1')).toEqual({ ok: false, code });
  });

  it('of an email for the day is not one of the person', async () => {
    for (const message of ['QUOTA_EXCEEDED : Exceeded', 'RESOURCE_EXHAUSTED']) {
      refuses(message);
      expect(await client.sendVerification('token-1', 'en')).toEqual({
        ok: false,
        code: 'mail_paused',
      });
    }
    refuses('TOO_MANY_ATTEMPTS_TRY_LATER');
    expect(await client.sendVerification('token-1', 'en')).toMatchObject({ code: 'too_many' });
  });

  it('is read from its status when its message is a sentence', async () => {
    const message = 'Quota exceeded for quota metric';
    web.answer = () => ({
      status: 429,
      json: { error: { code: 429, message, status: 'RESOURCE_EXHAUSTED' } },
    });
    expect(await client.signIn(EMAIL, PASSWORD)).toMatchObject({ code: 'too_many' });
  });

  it.each([
    ['a page', { status: 502, text: '<html></html>', type: 'text/html' }],
    ['no reason', { status: 400, json: {} }],
    ['a good status and no JSON', { text: 'yes' }],
  ])('with %s has a code of its own', async (_, answer) => {
    web.answer = () => answer;
    expect(await client.signIn(EMAIL, PASSWORD)).toEqual({ ok: false, code: 'firebase_other' });
  });

  it('says nothing of the error of a network that is away', async () => {
    web.answer = () => new TypeError(`failed for ${PASSWORD}`);
    expect(await client.signUp(EMAIL, PASSWORD)).toEqual({ ok: false, code: 'firebase_offline' });
  });

  it('comes when a body breaks off', async () => {
    client = firebaseClient(CONFIG, () =>
      Promise.resolve({ ok: true, text: () => Promise.reject(new Error('cut')) } as Response),
    );
    expect(await client.signUp(EMAIL, PASSWORD)).toEqual({ ok: false, code: 'firebase_offline' });
  });
});

describe('what a token says of the email', () => {
  it.each([
    ['confirmed', tokenOf({ email_verified: true, name: 'J\u00fcrgen' }), true],
    ['not confirmed', tokenOf({ email_verified: false }), false],
    ['nothing', tokenOf({}), false],
    ['a word in place of yes', tokenOf({ email_verified: 'true' }), false],
    ['no claims at all', 'x', false],
    ['claims that are no JSON', 'x.eA.x', false],
    ['claims that are no base64', 'x.\u{1f600}.x', false],
    ['null', tokenOf({}).replace(/\..*\./, `.${btoa('null')}.`), false],
  ])('%s', (_, token, is) => {
    expect(emailVerified(token)).toBe(is);
  });
});
