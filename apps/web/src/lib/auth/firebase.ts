import { isObject } from '@pitchkin/engine';
import type { AppConfig } from '../../../config/flavor';

/** Why Google's sign-in service did not do what it was asked. */
export type FirebaseCode =
  | 'email_exists'
  | 'wrong_login'
  | 'weak_password'
  | 'too_many'
  | 'mail_paused'
  | 'disabled'
  | 'login_gone'
  | 'firebase_off'
  | 'firebase_offline'
  | 'firebase_other';
/** A login at Google. It stays in memory, and only the ID token ever goes to our own server. */
export type Login = { idToken: string; refreshToken: string; uid: string };
/** The answer of Google's sign-in service. */
export type Fb<T> = { ok: true; value: T } | { ok: false; code: FirebaseCode };

/** Google's sign-in service, which keeps the passwords. None of it throws. */
export interface FirebaseClient {
  signUp(email: string, password: string): Promise<Fb<Login>>;
  signIn(email: string, password: string): Promise<Fb<Login>>;
  /** Gets a new ID token, which tells whether the email was confirmed meanwhile. */
  refresh(refreshToken: string): Promise<Fb<Login>>;
  sendVerification(idToken: string, locale: string): Promise<Fb<true>>;
  /** Deletes the login for good. */
  remove(idToken: string): Promise<Fb<true>>;
}

/** How long Google may take, in milliseconds. */
const PATIENCE = 15_000;

/** Google's words for what went wrong. Everything else is `firebase_other`. */
const CODES: ReadonlyMap<string, FirebaseCode> = new Map([
  ['EMAIL_EXISTS', 'email_exists'],
  ['INVALID_LOGIN_CREDENTIALS', 'wrong_login'],
  ['INVALID_PASSWORD', 'wrong_login'],
  ['EMAIL_NOT_FOUND', 'wrong_login'],
  ['INVALID_EMAIL', 'wrong_login'],
  ['WEAK_PASSWORD', 'weak_password'],
  ['PASSWORD_DOES_NOT_MEET_REQUIREMENTS', 'weak_password'],
  ['TOO_MANY_ATTEMPTS_TRY_LATER', 'too_many'],
  ['QUOTA_EXCEEDED', 'mail_paused'],
  ['RESOURCE_EXHAUSTED', 'mail_paused'],
  ['USER_DISABLED', 'disabled'],
  ['TOKEN_EXPIRED', 'login_gone'],
  ['INVALID_REFRESH_TOKEN', 'login_gone'],
  ['USER_NOT_FOUND', 'login_gone'],
  ['INVALID_ID_TOKEN', 'login_gone'],
  ['CREDENTIAL_TOO_OLD_LOGIN_AGAIN', 'login_gone'],
]);

/** Reads a refusal: the first word of its message, or its status where the message is a sentence. */
function codeOf(data: unknown): FirebaseCode {
  const error = isObject(data) ? data['error'] : null;
  if (!isObject(error)) return 'firebase_other';
  const [word = ''] = String(error['message']).split(/[ :]/);
  return CODES.get(word) ?? CODES.get(String(error['status'])) ?? 'firebase_other';
}

/** Reads a login out of an answer; the two services name its parts differently. */
function loginOf(data: Record<string, unknown>, names: readonly string[]): Fb<Login> {
  const [idToken, refreshToken, uid] = names.map((name) => data[name]);
  if (typeof idToken !== 'string' || typeof refreshToken !== 'string' || typeof uid !== 'string')
    return { ok: false, code: 'firebase_other' };
  return { ok: true, value: { idToken, refreshToken, uid } };
}
const ACCOUNT = ['idToken', 'refreshToken', 'localId'] as const;
const TOKEN = ['id_token', 'refresh_token', 'user_id'] as const;

/**
 * Google's sign-in service over its REST API, with the public key of the project. What the person typed
 * goes in the body and nowhere else; no cookie of Google's is sent or kept, and nothing of an error but a
 * fixed code goes on.
 *
 * @param cfg The key and the addresses of this build.
 * @param fetchFn The fetch of the page.
 * @returns The client. Without a key it asks nothing.
 */
export function firebaseClient(cfg: AppConfig['firebase'], fetchFn: typeof fetch): FirebaseClient {
  const send = async (
    address: string,
    body: string,
    headers: Record<string, string>,
  ): Promise<Fb<Record<string, unknown>>> => {
    if (cfg.key === '') return { ok: false, code: 'firebase_off' };
    let ok: boolean;
    let text: string;
    try {
      const answer = await fetchFn(`${address}?key=${encodeURIComponent(cfg.key)}`, {
        method: 'POST',
        credentials: 'omit',
        // The key works only for the address of the app, which the page's own policy would hide.
        referrerPolicy: 'strict-origin',
        cache: 'no-store',
        redirect: 'error',
        headers,
        body,
        signal: AbortSignal.timeout(PATIENCE),
      });
      ({ ok } = answer);
      text = await answer.text();
    } catch {
      return { ok: false, code: 'firebase_offline' };
    }
    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      // The error quotes the text, so it goes no further.
    }
    return ok && isObject(data) ? { ok, value: data } : { ok: false, code: codeOf(data) };
  };
  const account = (
    what: 'signUp' | 'signInWithPassword' | 'sendOobCode' | 'delete',
    body: object,
    headers: Record<string, string> = {},
  ): Promise<Fb<Record<string, unknown>>> =>
    send(`${cfg.identity}/accounts:${what}`, JSON.stringify(body), {
      'Content-Type': 'application/json',
      ...headers,
    });
  /** Only a request for an email is held to the emails of the day. */
  const notMail = <T>(answer: Fb<T>): Fb<T> =>
    !answer.ok && answer.code === 'mail_paused' ? { ok: false, code: 'too_many' } : answer;
  const withPassword = async (
    what: 'signUp' | 'signInWithPassword',
    email: string,
    password: string,
  ): Promise<Fb<Login>> => {
    const answer = notMail(await account(what, { email, password, returnSecureToken: true }));
    return answer.ok ? loginOf(answer.value, ACCOUNT) : answer;
  };

  return {
    signUp: (email, password) => withPassword('signUp', email, password),
    signIn: (email, password) => withPassword('signInWithPassword', email, password),
    refresh: async (refreshToken) => {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      const answer = notMail(
        await send(`${cfg.token}/token`, body.toString(), {
          'Content-Type': 'application/x-www-form-urlencoded',
        }),
      );
      return answer.ok ? loginOf(answer.value, TOKEN) : answer;
    },
    sendVerification: async (idToken, locale) => {
      const answer = await account(
        'sendOobCode',
        { requestType: 'VERIFY_EMAIL', idToken },
        { 'X-Firebase-Locale': locale },
      );
      return answer.ok ? { ok: true, value: true } : answer;
    },
    remove: async (idToken) => {
      const answer = notMail(await account('delete', { idToken }));
      return answer.ok ? { ok: true, value: true } : answer;
    },
  };
}

/** Says whether a token names its email as confirmed. That is for the screen; the server checks it. */
export function emailVerified(idToken: string): boolean {
  try {
    const claims = (idToken.split('.')[1] ?? '').replaceAll('-', '+').replaceAll('_', '/');
    const said: unknown = JSON.parse(atob(claims));
    return isObject(said) && said['email_verified'] === true;
  } catch {
    return false;
  }
}
