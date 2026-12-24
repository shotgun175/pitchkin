import type { Clock, SessionReply } from '@pitchkin/engine';
import type { SignupStore } from '../db/settings';
import type { Lock } from '../sync';
import { askInside, call, isLost, type Enter, type Trouble, type Way } from './api';
import { problemIn, problemOf, type AuthCode, type Problem } from './errors';
import type { FirebaseClient, Login } from './firebase';

/** What a sign-in with a password needs. */
export type SigninPorts = Way & {
  firebase: Pick<FirebaseClient, 'signIn' | 'remove'>;
  /** Gives the store of now, where a sign-up with the same login may wait. */
  state: () => Pick<SignupStore, 'get' | 'clear'>;
  clock: Clock;
  locale: () => string;
  /** The lock between the tabs of this phone. */
  lock?: Lock;
};

/**
 * The answer to a sign-in. `next` says what can help: to type the `password`, to try `again` without it, to
 * `remove` a login that has no account, or nothing of these.
 */
export type SigninAnswer =
  | { ok: true; body: SessionReply }
  | { ok: false; code: AuthCode; problem: Problem; next: 'password' | 'again' | 'remove' | null };

/** How long a login is of use. The server takes one of the last five minutes, by its own clock. */
const LOGIN_LIFE = 240_000;
/** The longest code that the server reads. */
const MAX_CODE = 40;

/** What can help after a refusal; everything that is not here may go better with the same login. */
const NEXT: Partial<Record<Trouble, 'password' | 'remove' | null>> = {
  token_invalid: 'password',
  no_account: 'remove',
  account_deactivated: null,
  already_signed_in: null,
};

const failed = (
  code: AuthCode,
  next: 'password' | 'again' | 'remove' | null,
  problem = problemOf(code),
): SigninAnswer => ({ ok: false, code, problem, next });

/**
 * Signs in with an email and a password. The password goes to the sign-in service and is never kept. The
 * login stays in memory while a second try without the password can help.
 */
export class PasswordSignIn {
  private readonly p: SigninPorts;
  private login: Login | null = null;
  private since = 0;
  /** Whether the server has said that this login has no account. */
  private isUnused = false;

  /** Creates it; it does nothing yet. */
  constructor(p: SigninPorts) {
    this.p = p;
  }

  /** Signs in. */
  async signIn(email: string, password: string): Promise<SigninAnswer> {
    this.forget();
    const address = email.trim();
    if (address === '' || password === '') return failed('wrong_login', 'password');
    const answer = await this.p.firebase.signIn(address, password);
    if (!answer.ok) return failed(answer.code, 'password');
    this.login = answer.value;
    this.since = this.p.clock.now();
    return this.again();
  }

  /** Tries once more with the login of the last try. */
  async again(): Promise<SigninAnswer> {
    const { enter, clock, locale } = this.p;
    const { login } = this;
    if (login === null || clock.now() - this.since >= LOGIN_LIFE) {
      this.forget();
      return failed('login_gone', 'password');
    }
    const answer = await askInside(enter, () =>
      call<SessionReply>('POST', '/api/auth/signin', { idToken: login.idToken, locale: locale() }),
    );
    if (answer.ok) {
      this.forget();
      return answer;
    }
    const { code } = answer;
    const next = NEXT[code];
    this.isUnused = next === 'remove';
    if (next === 'password' || next === null) this.forget();
    return failed(code, next === undefined ? 'again' : next, problemAfter(answer));
  }

  /**
   * Deletes a login for which the server has said that it has no account. It asks the server once more
   * before, because the person may have finished a sign-up on another phone meanwhile.
   *
   * @returns Null when the login is gone, or else what the server or the service said.
   */
  async removeLogin(): Promise<SigninAnswer | null> {
    const { login, isUnused } = this;
    const answer = await this.again();
    if (login === null || !isUnused || answer.ok || answer.code !== 'no_account') return answer;
    const removed = await this.p.firebase.remove(login.idToken);
    if (!removed.ok) return failed(removed.code, 'remove');
    this.forget();
    return null;
  }

  /** Forgets the login, as when the person leaves the page. */
  forget(): void {
    this.login = null;
    this.isUnused = false;
  }
}

/** The text for a refusal; after a lost answer the person may be signed in. */
const problemAfter = (answer: Parameters<typeof problemIn>[0]): Problem =>
  isLost(answer.code) ? problemOf('signin_unsure') : problemIn(answer);

/**
 * Signs in with a recovery code, which works once. It is sent once and kept nowhere.
 *
 * @param code The code as the person typed it.
 * @param enter The app's way in.
 * @param locale The language of the person.
 */
export async function recoverySignIn(
  code: string,
  enter: Enter,
  locale: string,
): Promise<SigninAnswer> {
  // A keyboard may put a longer dash where the person typed two.
  const letters = code.replace(/[\s\p{Dash}]/gu, '');
  if (letters === '' || letters.length > MAX_CODE) return failed('code_invalid', null);
  const answer = await askInside(enter, () =>
    call<SessionReply>('POST', '/api/auth/recovery', { code: letters, locale }),
  );
  return answer.ok ? answer : failed(answer.code, null, problemAfter(answer));
}
