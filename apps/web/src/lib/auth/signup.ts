import type { Clock, SignupReply } from '@pitchkin/engine';
import { webLock } from '../app/lock';
import type { SignupState, SignupStore } from '../db/settings';
import type { Lock } from '../sync';
import { askInside, call, isFree, refusal, type Api, type Trouble, type Way } from './api';
import { earlierBy, whileUnseen } from './codes';
import { problemIn, problemOf, type Problem } from './errors';
import { emailVerified, type Fb, type FirebaseClient, type Login } from './firebase';
import { isName } from './names';
import { breached, checkPassword } from './password';

/** What a sign-up with a password needs. */
export type SignupPorts = Way & {
  firebase: FirebaseClient;
  /** Gives the store of now, where the sign-up is kept while the person is away in their mail. */
  state: () => Pick<SignupStore, 'get' | 'put' | 'clear'>;
  clock: Clock;
  /** The language of the emails and of the account. */
  locale: () => string;
  /** The lock between the tabs of this phone. */
  lock?: Lock;
};

/** What a person gives to sign up. */
export type SignupInput = {
  invite: { id: string; secret: string };
  name: string;
  email: string;
  password: string;
};

/**
 * Where a sign-up is. `verify` waits for the person to tap the link in the email; with `needsPassword` the
 * phone has no login any more and asks for the password, and with `wait` it sent no other email yet, and
 * does so in as many seconds. `done` has the recovery codes, which nobody can show again. `stopped` is
 * over, or never began; `go` says where the person goes on, if anywhere, and `reset` brings the email
 * whose password they may not know any more.
 */
export type SignupStep =
  | { at: 'verify'; email: string; needsPassword: boolean; problem?: Problem; wait?: number }
  /** The name and the invite are those of the account, which another tab may have begun. */
  | { at: 'done'; codes: string[]; name: string; invite: string }
  | { at: 'stopped'; problem: Problem; go: 'signin' | 'home' | null }
  | { at: 'stopped'; problem: Problem; go: 'reset'; email: string };

/** The lock of whoever changes the one sign-up of this phone, or deletes a login that it may use. */
export const SIGNUP_LOCK = 'pitchkin-signup';
/** How long the person waits before they can ask for another email. */
const MAIL_GAP = 60_000;
/** The answers after which it is certain that this very request wrote nothing. */
const WROTE_NOTHING: readonly Trouble[] = [
  'token_invalid',
  'busy',
  'rate_limited',
  'upstream_unavailable',
];

const stopped = (problem: Problem, go: 'signin' | 'home' | null = null): SignupStep => ({
  at: 'stopped',
  problem,
  go,
});

/**
 * Signs up with an email and a password. The login at the sign-in service comes first, the person confirms
 * their email, and only then our own server makes the account.
 *
 * It deletes a login only when that can belong to no account: this sign-up made it itself, no request for
 * an account was ever sent with it, and the server or the unconfirmed email says that there is none. In
 * doubt the login stays, because without it nobody could open the account.
 *
 * The password is never kept, not even here: it goes to the sign-in service and is gone. The login stays
 * in memory until the sign-up ends. Every step has an answer; only `cancel` rejects, when the phone's own
 * store does not answer.
 */
export class PasswordSignup {
  private readonly p: SignupPorts;
  private login: Login | null = null;
  /** When the last email was asked for. */
  private mailedAt: number | null = null;
  private tapping: Promise<SignupStep> | null = null;
  /** The email of the sign-up that was shown last, for when the store does not answer. */
  private shown: string | null = null;

  /** Creates it; it does nothing yet. */
  constructor(p: SignupPorts) {
    this.p = p;
  }

  /** Begins a sign-up in place of the last one. */
  start(i: SignupInput): Promise<SignupStep> {
    this.shown = null;
    return this.whenFree(() => this.begin({ ...i, email: i.email.trim() }));
  }

  /** Finds the sign-up that was begun, as after a restart; null when there is none. It sends nothing. */
  async resume(): Promise<SignupStep | null> {
    // One that is there goes with the sign-out that waits, and whoever opened the page has tried nothing.
    if (!(await isFree(this.p))) return null;
    return this.told(async () => {
      const state = await this.read();
      return state && this.waits(state);
    });
  }

  /**
   * Goes on, because the person says that they tapped the link in the email, or because the app was opened
   * again. A second call meanwhile gets the same answer, unless it brings a password that is needed.
   *
   * @param password The password, when the last step asked for it.
   */
  tapped(password?: string): Promise<SignupStep> {
    const before = this.tapping;
    if (before !== null && password === undefined) return before;
    const look = (): Promise<SignupStep> => this.whenFree(() => this.check(password, true));
    const mine = (
      before === null
        ? look()
        : before.then((step) => (step.at === 'verify' && step.needsPassword ? look() : step))
    ).finally(() => {
      if (this.tapping === mine) this.tapping = null;
    });
    this.tapping = mine;
    return mine;
  }

  /** Sends the email again, but not within a minute. */
  resend(): Promise<SignupStep> {
    return this.told(async () => {
      const state = await this.read();
      if (state === null) return stopped(problemOf('over'));
      if (this.login === null) return this.waits(state, problemOf('login_gone'));
      const since = this.p.clock.now() - (this.mailedAt ?? -Infinity);
      return since >= 0 && since < MAIL_GAP
        ? { ...this.waits(state), wait: Math.ceil((MAIL_GAP - since) / 1_000) }
        : this.mail(state, this.login);
    });
  }

  /** Gives the sign-up up. */
  cancel(): Promise<void> {
    return this.alone(async () => {
      const state = await this.read();
      const { login } = this;
      if (state !== null && login !== null && state.made && !state.sent) {
        const now = await this.p.firebase.refresh(login.refreshToken);
        // The server makes no account without a confirmed email, on whatever phone it was asked.
        if (now.ok && !emailVerified(now.value.idToken))
          await this.p.firebase.remove(now.value.idToken);
      }
      await this.end();
    });
  }

  /** Lets no other tab touch the sign-up meanwhile, or one could delete the login that another one uses. */
  private async alone<T>(fn: () => Promise<T>): Promise<T> {
    // Whoever waits for a lock gets it, so this is never 'taken'.
    return (await (this.p.lock ?? webLock).run(SIGNUP_LOCK, fn)) as T;
  }

  /** Does a step alone, and has an answer also when the store has none, as in an app that is broken. */
  private async told<T extends SignupStep | null>(fn: () => Promise<T>): Promise<T | SignupStep> {
    try {
      return await this.alone(fn);
    } catch {
      return this.refuses(problemOf('busy'));
    }
  }

  /** Does a step after a sign-out that waits is finished, or says that it could not be. */
  private async whenFree(fn: () => Promise<SignupStep>): Promise<SignupStep> {
    return (await isFree(this.p)) ? this.told(fn) : this.refuses(problemOf('signing_out'));
  }

  /** The step for when nothing could be looked up: the sign-up that is shown goes on being shown. */
  private refuses(problem: Problem): SignupStep {
    const { shown: email, login } = this;
    return email === null
      ? stopped(problem)
      : { at: 'verify', email, needsPassword: login === null, problem };
  }

  /** The sign-up on the disk. A login that belongs to another one is of no use any more. */
  private async read(): Promise<SignupState | null> {
    const state = await this.p.state().get(this.p.clock.now());
    if (this.login?.uid !== state?.uid) this.login = null;
    return state;
  }

  /** The step in which the person has something to do. */
  private waits({ email }: SignupState, problem?: Problem): Extract<SignupStep, { at: 'verify' }> {
    const needsPassword = this.login === null;
    this.shown = email;
    return { at: 'verify', email, needsPassword, ...(problem === undefined ? {} : { problem }) };
  }

  /** Forgets the sign-up. */
  private async end(): Promise<void> {
    this.login = null;
    await this.p.state().clear();
  }

  private async begin({ invite, name, email, password }: SignupInput): Promise<SignupStep> {
    const length = checkPassword(password);
    if (length !== 'ok') return stopped(problemOf(length));
    // Otherwise the server says so after the email, when nobody can change the name any more.
    if (!isName(name)) return stopped(problemOf('name_invalid'));
    // A store that does not answer could not keep the login that is made next.
    await this.read();
    if (await breached(password)) return stopped(problemOf('breached'));

    const { firebase, state, clock } = this.p;
    let answer = await firebase.signUp(email, password);
    const made = answer.ok;
    if (!answer.ok && answer.code === 'email_exists') {
      answer = await firebase.signIn(email, password);
      if (!answer.ok && answer.code === 'wrong_login')
        return { at: 'stopped', problem: problemOf('email_exists'), go: 'reset', email };
    } else if (!answer.ok && answer.code === 'wrong_login') return stopped(problemOf('bad_email'));
    if (!answer.ok) return stopped(problemOf(answer.code));

    const { uid, idToken } = answer.value;
    const startedAt = clock.now();
    const begun: SignupState = {
      ...{ invite, name, email, uid, step: 'verify', made, sent: false, startedAt },
    };
    try {
      await state().put(begun);
    } catch {
      // The phone has no room. A login that was made a moment ago has no account yet.
      if (made) await firebase.remove(idToken);
      return stopped(problemOf('busy'));
    }
    this.login = answer.value;
    return this.mail(begun, answer.value);
  }

  /** Asks for the email, with a new token when the login has run out. */
  private async mail(state: SignupState, login: Login): Promise<SignupStep> {
    const { firebase, locale, clock } = this.p;
    let answer = await firebase.sendVerification(login.idToken, locale());
    if (!answer.ok && answer.code === 'login_gone') {
      const now = await this.renew(login);
      answer = now.ok ? await firebase.sendVerification(now.value.idToken, locale()) : now;
    }
    if (!answer.ok) return this.waits(state, problemOf(answer.code));
    this.mailedAt = clock.now();
    return this.waits(state);
  }

  /** Gets a new token, and forgets a login that has run out. */
  private async renew(login: Login): Promise<Fb<Login>> {
    const answer = await this.p.firebase.refresh(login.refreshToken);
    if (answer.ok) this.login = answer.value;
    else if (answer.code === 'login_gone') this.login = null;
    return answer;
  }

  /** Gets a new token, by the login or else by the password. */
  private async sign(state: SignupState, password: string | undefined): Promise<Fb<Login> | null> {
    const renewed = this.login === null ? null : await this.renew(this.login);
    if (this.login !== null || password === undefined) return renewed;
    const answer = await this.p.firebase.signIn(state.email, password);
    if (answer.ok) this.login = answer.value;
    return answer;
  }

  /**
   * Looks whether the email is confirmed, and signs up when it is.
   *
   * @param password The password, for a phone that has no login any more.
   * @param mayRepeat Whether to try once more with a new token when the server does not take this one.
   */
  private async check(password: string | undefined, mayRepeat: boolean): Promise<SignupStep> {
    let state = await this.read();
    if (state === null) return stopped(problemOf('over'));
    const answer = await this.sign(state, password);
    if (answer === null) return this.waits(state);
    if (!answer.ok) return this.waits(state, problemOf(answer.code));
    const login = answer.value;
    if (login.uid !== state.uid) {
      // The email has a new login, which this sign-up did not make.
      state = { ...state, uid: login.uid, made: false };
      await this.p.state().put(state);
    }
    if (!emailVerified(login.idToken)) return this.waits(state, problemOf('unconfirmed'));
    return this.submit(state, login, mayRepeat);
  }

  /** Has the account made. */
  private async submit(state: SignupState, login: Login, mayRepeat: boolean): Promise<SignupStep> {
    const { invite } = state;
    const note = { by: 'password', invite: invite.id, key: login.uid, account: null } as const;
    const earlier = await earlierBy(this.p.settings, invite.id);
    const answer = await askInside(this.p.enter, () =>
      whileUnseen(this.p.settings(), { ...note, at: this.p.clock.now() }, () => this.post(login)),
    );
    if (answer.ok) {
      this.login = null;
      // The next look at a sign-up that stays there finds that it is over.
      await this.p
        .state()
        .clear()
        .catch(() => undefined);
      const { codes, account } = answer.body;
      return { at: 'done', codes, name: account.name, invite: invite.id };
    }
    switch (answer.code) {
      case 'token_invalid':
        // The server says this also when it cannot check any token, so it is not about the password.
        return mayRepeat ? this.check(undefined, false) : this.waits(state, problemOf('busy'));
      case 'invite_invalid':
      case 'forbidden':
      case 'rejected': {
        // Of a rejection for any other reason nobody knows that the account was looked for first.
        if (answer.code === 'rejected' && answer.reason !== 'kind_not_supported')
          return this.waits(state, problemIn(answer));
        // The server looks for the account first, so there is none. `sent` is what the disk said before
        // this request: after one whose answer was lost, the account may be on its way.
        const isUnused = state.made && !state.sent;
        if (isUnused) await this.p.firebase.remove(login.idToken);
        await this.end();
        if (answer.code === 'forbidden') return stopped(problemOf('passkey_only'));
        if (answer.code === 'rejected') return stopped(problemIn(answer));
        // An earlier sign-up, whose answer was lost, may be the one that used the invite.
        if (earlier === 'passkey') return stopped(problemOf('signup_unsure'), 'signin');
        if (!isUnused) return stopped(problemOf('may_exist'), 'signin');
        return earlier === null
          ? stopped(problemIn(answer))
          : stopped(problemOf('password_unsure'), 'signin');
      }
      case 'conflict':
        await this.end();
        return stopped(problemOf('may_exist'), 'signin');
      case 'already_signed_in':
        await this.end();
        return stopped(problemIn(answer), 'home');
      case 'account_deactivated':
        await this.end();
        return stopped(problemIn(answer));
      default:
        return this.waits(state, problemIn(answer));
    }
  }

  /**
   * Sends the sign-up, and notes on the disk before that it was sent. Only an answer that proves that this
   * request wrote nothing takes the note back, and only to what it was: an earlier request whose answer
   * was lost may have made the account.
   */
  private async post(login: Login): Promise<Api<SignupReply>> {
    const { state, clock, locale } = this.p;
    const before = await state().get(clock.now());
    // Another tab has ended it while this one waited for the app.
    if (before?.uid !== login.uid) return refusal('busy');
    await state().put({ ...before, sent: true });
    const answer = await call<SignupReply>('POST', '/api/auth/signup', {
      invite: before.invite,
      idToken: login.idToken,
      displayName: before.name,
      locale: locale(),
    });
    if (!answer.ok && WROTE_NOTHING.includes(answer.code))
      await state()
        .put(before)
        .catch(() => undefined);
    return answer;
  }
}
