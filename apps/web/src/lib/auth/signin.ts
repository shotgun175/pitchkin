import type { Clock, SessionReply } from '@pitchkin/engine';
import type { SignupStore } from '../db/settings';
import type { Lock } from '../sync';
import { webLock } from '../app/lock';
import { askInside, call, isFree, isLost, type Enter, type Trouble, type Way } from './api';
import { foundOwner } from './codes';
import { problemIn, problemOf, type AuthCode, type Problem } from './errors';
import type { FirebaseClient, Login } from './firebase';
import { SIGNUP_LOCK } from './signup';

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
 * `remove` a login that has no account, or nothing of these. `cancelled` is the answer to a sign-in that the
 * page was left with before anything was sent to our server; there is nothing to say about it.
 */
export type SigninAnswer =
  | { ok: true; body: SessionReply }
  | {
      ok: false;
      code: AuthCode | 'cancelled';
      problem: Problem | null;
      next: 'password' | 'again' | 'remove' | null;
    };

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

const CANCELLED: SigninAnswer = { ok: false, code: 'cancelled', problem: null, next: null };

/**
 * Signs in with an email and a password. The password goes to the sign-in service and is never kept. The
 * login stays in memory while a second try without the password can help.
 */
export class PasswordSignIn {
  private readonly p: SigninPorts;
  /** The login, since when it is there, and whether the server has said that it has no account. */
  private now: { login: Omit<Login, 'refreshToken'>; since: number; isUnused: boolean } | null =
    null;
  /** The number of the last use. An earlier one that still waits for an answer sends nothing more. */
  private latest = 0;

  /** Creates it; it does nothing yet. */
  constructor(p: SigninPorts) {
    this.p = p;
  }

  /** Signs in, in place of a sign-in that is under way. */
  async signIn(email: string, password: string): Promise<SigninAnswer> {
    this.forget();
    const mine = this.latest;
    const address = email.trim();
    if (address === '' || password === '') return failed('wrong_login', 'password');
    if (!(await isFree(this.p))) return failed('signing_out', 'password');
    if (mine !== this.latest) return CANCELLED;
    const answer = await this.p.firebase.signIn(address, password);
    if (mine !== this.latest) return CANCELLED;
    if (!answer.ok) return failed(answer.code, 'password');
    // The refresh token would be good for years, and nobody here needs it.
    const { idToken, uid } = answer.value;
    this.now = { login: { idToken, uid }, since: this.p.clock.now(), isUnused: false };
    return this.again();
  }

  /** Tries once more with the login of the last try. */
  async again(): Promise<SigninAnswer> {
    const { enter, settings, clock, locale } = this.p;
    const { now, latest: mine } = this;
    if (now === null || clock.now() - now.since >= LOGIN_LIFE) {
      this.now = null;
      return failed('login_gone', 'password');
    }
    let isSent = false;
    const answer = await askInside(enter, () => {
      // The app may have been busy for a while.
      if (mine !== this.latest) return Promise.reject(new Error('cancelled'));
      isSent = true;
      const { idToken } = now.login;
      return call<SessionReply>('POST', '/api/auth/signin', { idToken, locale: locale() });
    });
    // Once it was sent, whoever is here now may be another one, and the answer says so.
    if (!isSent && mine !== this.latest) return CANCELLED;
    const next = answer.ok ? null : NEXT[answer.code];
    now.isUnused = next === 'remove';
    if (this.now === now && (next === 'password' || next === null)) this.now = null;
    if (answer.ok) {
      await foundOwner(settings, now.login.uid, answer.body);
      return answer;
    }
    return failed(answer.code, next === undefined ? 'again' : next, problemAfter(answer));
  }

  /**
   * Deletes a login for which the server has said that it has no account. It asks the server once more
   * before, because the person may have finished a sign-up on another phone meanwhile, and it lets no tab
   * send one in between. A sign-up that waits with this login is over then.
   *
   * @returns Null when the login is gone, or else what the server or the service said.
   */
  async removeLogin(): Promise<SigninAnswer | null> {
    // Whoever waits for a lock gets it, so this is never 'taken'.
    return (await (this.p.lock ?? webLock).run(SIGNUP_LOCK, () => this.remove())) as Awaited<
      ReturnType<PasswordSignIn['remove']>
    >;
  }

  /** Forgets the login and ends what is under way, as when the person leaves the page. */
  forget(): void {
    this.latest += 1;
    this.now = null;
  }

  private async remove(): Promise<SigninAnswer | null> {
    const { now } = this;
    const wasUnused = now?.isUnused === true;
    const answer = await this.again();
    if (now === null || !wasUnused || answer.ok || answer.code !== 'no_account') return answer;
    const removed = await this.p.firebase.remove(now.login.idToken);
    // One that is not there any more went with an earlier try, whose answer was lost.
    if (!removed.ok && removed.code !== 'login_gone') return failed(removed.code, 'remove');
    if (this.now === now) this.now = null;
    await this.endSignup(now.login.uid).catch(() => undefined);
    return null;
  }

  /** Ends the sign-up that waits on this phone with a login, which nobody can finish without it. */
  private async endSignup(uid: string): Promise<void> {
    const state = this.p.state();
    if ((await state.get(this.p.clock.now()))?.uid === uid) await state.clear();
  }
}

/** The text for a refusal; after a lost answer the person may be signed in. */
const problemAfter = (
  answer: Parameters<typeof problemIn>[0],
  lost: AuthCode = 'signin_unsure',
): Problem => (isLost(answer.code) ? problemOf(lost) : problemIn(answer));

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
  return answer.ok ? answer : failed(answer.code, null, problemAfter(answer, 'recovery_unsure'));
}
