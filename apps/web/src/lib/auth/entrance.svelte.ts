// What stands behind the screen for signing in: the ways in, what the person is asked before one of them is
// gone, and what is said afterwards. No password, code or token is ever a part of it: a password and a code
// are taken out of their fields in the moment in which they are sent, and the login stays inside
// PasswordSignIn.
import type { Clock, SessionReply } from '@pitchkin/engine';
import type { App } from '../app/app.svelte';
import { hold } from '../app/update.svelte';
import { within } from '../app/wipe';
import { reviewList, type OutboxItem } from '../sync';
import { isLost, refusal, type Enter, type Trouble, type Way } from './api';
import { unseenHeard } from './codes';
import { problemOf, type AuthCode, type Problem } from './errors';
import type { FirebaseClient } from './firebase';
import { endPasskeys, passkeySignIn, type PasskeyAnswer } from './passkey';
import { PasswordSignIn, recoverySignIn, type SigninAnswer } from './signin';
import { unseenCodes } from './unseen-codes';

/**
 * What the screen shows. `unfinished` is for a login without an account, `in` for after a sign-in, and `taken`
 * for a phone that turned out to be signed in to another account.
 */
export type Step = 'ways' | 'forgot' | 'mailed' | 'code' | 'unfinished' | 'in' | 'taken';
/** What the person tried; `login` is the removal of one that has no account. */
export type Tried = 'passkey' | 'password' | 'code' | 'login';
/** What went wrong with it, and what the button beside it does. `isField` says that something is typed anew. */
export type Told = {
  /** What was tried, or the field for the email when that is empty. */
  at: Tried | 'email';
  problem: Problem;
  isField: boolean;
  again: (() => Promise<boolean>) | null;
};
/**
 * What would be lost, about which the person is asked first. `kept` was made by a guest whose session has
 * ended, and goes when somebody signs in; `unsent` is that of the guest who is here, and goes only when
 * their account has a name of its own in the group, which nobody can say before.
 */
export type Question = {
  kind: 'kept' | 'unsent';
  /** The ids of the changes. */
  ids: readonly string[];
  /** When the oldest was made. */
  oldest: number;
  /** How many of them could still be sent; the server has refused the others. */
  waiting: number;
  /** Says that they were tried to be sent once more, in vain. */
  isStuck: boolean;
  /** Why, where there is more to say of it. */
  why: Problem | null;
};
/** What there is to say after a sign-in, and whether to offer a passkey. */
export type After = { usedCode: boolean; codes: Problem | null; offer: boolean };

/** What the entrance needs. */
export type EntrancePorts = {
  app: Pick<
    App,
    | 'phase'
    | 'identity'
    | 'online'
    | 'asking'
    | 'unsent'
    | 'store'
    | 'settings'
    | 'signup'
    | 'enter'
    | 'finishSignOut'
    | 'askWho'
    | 'syncNow'
  >;
  firebase: Pick<FirebaseClient, 'signIn' | 'remove'>;
  clock: Clock;
  locale: () => string;
  /** Says whether this device itself can keep a passkey. */
  hasPasskey: () => Promise<boolean>;
};

type Answer = PasskeyAnswer<SessionReply> | SigninAnswer;

/** Says whether a guest made a change, as `unsent.keptGuest` counts them where nobody is signed in. */
const isKept = ({ by, reason }: OutboxItem): boolean =>
  by.tag !== null && by.account === null && reason !== 'identity';

/** How long the browser may take to say whether the device can keep a passkey. */
const PATIENCE = 2_000;
/** A wait for a passkey below the field that ends sooner was not ended by a person. */
const MOMENT = 1_000;
/** After these answers the same can be tried again at once. */
const isPassing = (code: Trouble | 'cancelled' | 'unsupported' | 'already'): boolean =>
  code === 'busy' || code === 'upstream_unavailable' || isLost(code as Trouble);

/** The refusals after which what was typed may be wrong; the others say nothing of it. */
const OF_THE_FIELD: readonly string[] = [
  ...(['wrong_login', 'token_invalid', 'login_gone', 'code_invalid'] satisfies AuthCode[]),
];

/** The ways to sign in on one screen. There is one try at a time, however often somebody taps. */
export class Entrance {
  /** What the app gives to whatever changes the session and has nothing to ask first. */
  readonly way: Way;
  private readonly p: EntrancePorts;
  private readonly signin: PasswordSignIn;
  private readonly canKeep: Promise<boolean>;

  private shownStep = $state<Step>('ways');
  private tried = $state<Tried | null>(null);
  private said = $state.raw<Told | null>(null);
  private asked = $state.raw<Question | null>(null);
  private wasRemoved = $state(false);
  private news = $state.raw<After | null>(null);
  private isOver = $state(false);
  private isOffering = $state(false);
  private isTired = $state(false);
  /** What the person agreed to lose. */
  private agreed = $state.raw<Pick<Question, 'kind' | 'ids'> | null>(null);

  /** What to do once the question is answered. */
  private wanted: (() => Promise<boolean>) | null = null;
  /** Counts the questions that were put away, so that what waited for one goes no further. */
  private closed = 0;
  /** What the last look before a request found that the person was not asked about. */
  private found: Question | null = null;
  /** Counts what ends the wait for a passkey below the field from here. */
  private cuts = 0;
  /** Lets the page load again, which it must not do while somebody is at a prompt. */
  private letGo: (() => void) | null = null;
  private isLeft = false;

  /** Creates it; nothing is asked yet. */
  constructor(p: EntrancePorts) {
    this.p = p;
    const { app } = p;
    this.way = {
      enter: (ask, ids) => app.enter(ask, ids),
      finishSignOut: () => app.finishSignOut(),
      settings: () => app.settings,
    };
    this.signin = new PasswordSignIn({ ...p, ...this.wayIn(), state: () => app.signup });
    this.canKeep = within(PATIENCE, p.hasPasskey()).catch(() => false);
  }

  /** What to show. */
  get step(): Step {
    return this.shownStep;
  }
  /** What is under way. */
  get running(): Tried | null {
    return this.tried;
  }
  /** What went wrong last. */
  get told(): Told | null {
    return this.said;
  }
  /** What the person has to decide before anything is sent. */
  get question(): Question | null {
    return this.asked;
  }
  /** Says that a login without an account was deleted. */
  get removed(): boolean {
    return this.wasRemoved;
  }
  /** What there is to say after a sign-in. */
  get after(): After | null {
    return this.news;
  }
  /** Says that the person is signed in and there is nothing left to do here, also by way of another tab. */
  get done(): boolean {
    const { phase, identity } = this.p.app;
    const isIn = phase === 'ready' && identity !== null && identity.account !== null;
    const isTold = this.shownStep === 'in' || this.shownStep === 'taken';
    return this.isOver || (isIn && this.tried === null && !isTold);
  }
  /** Says whether the browser should offer passkeys below the field for the email now. */
  get canOffer(): boolean {
    const isFree = this.tried === null && this.asked === null && !this.isOffering && !this.isTired;
    // What it offers is sent as soon as somebody picks it, so there may be nothing to ask before.
    return isFree && this.shownStep === 'ways' && this.p.app.online && !this.mayLose && !this.done;
  }

  /** Shows another part of the screen. */
  open(step: 'ways' | 'forgot' | 'mailed' | 'code'): void {
    if (this.tried !== null) {
      // The phone's Back cannot wait. A code that was sent still brings the person in.
      if (step === 'ways' && this.tried === 'code') this.shownStep = step;
      return;
    }
    this.cut();
    // The phone's Back leads out of a step also while there is a question about what was tried there.
    this.close();
    this.shownStep = step;
    this.said = null;
    this.wasRemoved = false;
    this.isTired = false;
  }

  /** Says that the email with the link was asked for, unless the person has gone back meanwhile. */
  mailed(): void {
    if (this.shownStep === 'forgot') this.open('mailed');
  }

  /** Signs in with a passkey. Nothing may wait between the tap and this, or the browser opens no prompt. */
  passkey(): Promise<boolean> {
    return this.attempt('passkey', () => passkeySignIn({ autofill: false }, this.wayIn()));
  }

  /**
   * Signs in with an email and a password.
   *
   * @param take Gives both, and empties the field of the password. It is called when they are sent.
   * @returns Whether it worked.
   */
  password(take: () => { email: string; password: string }): Promise<boolean> {
    return this.attempt('password', () => {
      const { email, password } = take();
      return this.signin.signIn(email, password);
    });
  }

  /** Signs in with a recovery code, which `take` gives in the same way. */
  code(take: () => string): Promise<boolean> {
    return this.attempt('code', () => recoverySignIn(take(), this.wayIn().enter, this.p.locale()));
  }

  /** Says that nothing is sent, because a field is empty. */
  lacks(at: 'email' | 'password' | 'code'): false {
    if (this.tried !== null) return false;
    this.wasRemoved = false;
    return this.tell(at, problemOf(`no_${at}`), null, true);
  }

  /** Has the browser offer the passkeys of the phone below the field for the email. */
  async offer(): Promise<void> {
    if (!this.canOffer) return;
    this.isOffering = true;
    const since = this.p.clock.now();
    const { cuts } = this;
    let isMine = false;
    const take = (): boolean => {
      // It comes once more by itself when the first try was too late for the server.
      if (isMine) return true;
      if (this.tried !== null) return false;
      isMine = true;
      this.tried = 'passkey';
      return true;
    };
    try {
      const answer = await passkeySignIn({ autofill: true }, this.wayIn(take));
      if (isMine || (this.tried === null && !answer.ok && answer.problem !== null))
        await this.heed('passkey', answer, () => this.passkey());
      // One that ends by itself would end by itself again.
      else if (cuts === this.cuts)
        this.isTired =
          answer.ok || answer.code !== 'cancelled' || this.p.clock.now() - since < MOMENT;
    } catch {
      this.isTired = true;
    } finally {
      this.isOffering = false;
      if (isMine) this.ends();
    }
  }

  /** Deletes a login that has no account. */
  async removeLogin(): Promise<boolean> {
    if (!this.begins('login')) return false;
    try {
      if (!this.p.app.online) return this.tell('login', problemOf('offline'), null);
      let answer = await this.signin.removeLogin();
      // After an answer that settled nothing, the first try only hears again that there is no account.
      if (answer !== null && !answer.ok && answer.code === 'no_account')
        answer = await this.signin.removeLogin();
      if (answer !== null) return await this.heed('login', answer, () => this.removeLogin());
      this.shownStep = 'ways';
      this.wasRemoved = true;
      return true;
    } finally {
      this.ends();
    }
  }

  /** Goes on with what was tried: the person agrees to lose what the question is about. */
  async agree(): Promise<void> {
    if (this.asked === null || this.tried !== null) return;
    const { kind, ids } = this.asked;
    this.agreed = { kind, ids };
    this.asked = null;
    await this.goOn();
  }

  /** Tries once more to send what the question is about, and goes on when that has worked. */
  async sendFirst(): Promise<void> {
    await this.goOn();
  }

  /** Puts the question away. Nothing is sent, and nothing is lost. */
  close(): void {
    this.closed += 1;
    this.asked = null;
    this.wanted = null;
    // Nothing waits for the login any more.
    this.signin.forget();
  }

  /** Forgets the login and what was agreed to, as when the page is hidden: somebody else may come back to it. */
  forget(): void {
    this.signin.forget();
    this.agreed = null;
  }

  /** Ends everything, because the person leaves the screen. What was sent already the app sees to. */
  leave(): void {
    this.isLeft = true;
    this.signin.forget();
    this.cut();
    // After an answer that was lost, one round decides who is here.
    if (this.p.app.asking) this.p.app.askWho();
  }

  /** Says at once whether there may be something to ask, before anything is looked up. */
  private get mayLose(): boolean {
    const { phase, identity, unsent } = this.p.app;
    const kind = phase === 'ready' ? 'unsent' : 'kept';
    if (this.agreed?.kind === kind) return false;
    return kind === 'kept'
      ? unsent.keptGuest > 0
      : identity?.account === null && unsent.waiting + unsent.blocked > 0;
  }

  /** Does what waited for the question. */
  private async goOn(): Promise<void> {
    await this.wanted?.();
  }

  /** Begins a try, unless there is one. */
  private begins(at: Tried): boolean {
    if (this.tried !== null || this.isLeft) return false;
    this.tried = at;
    this.letGo = hold('session');
    this.said = null;
    this.wasRemoved = false;
    return true;
  }

  /** Ends the wait for a passkey. */
  private cut(): void {
    this.cuts += 1;
    endPasskeys();
  }

  /** Ends a try. */
  private ends(): void {
    this.letGo?.();
    this.letGo = null;
    this.tried = null;
    this.isTired = false;
  }

  /** Tries one way in, once there is nothing left to ask. It says whether the person is in. */
  private async attempt(at: Tried, send: () => Promise<Answer>): Promise<boolean> {
    if (!this.begins(at)) return false;
    const again = (): Promise<boolean> => this.attempt(at, send);
    try {
      if (!this.p.app.online) return this.stop(at, 'offline');
      const hadToAsk = this.mayLose;
      // Between the tap and a passkey nothing may wait, unless there is something to ask.
      if ((hadToAsk || at !== 'passkey') && !(await this.isSettled(at, again))) return false;
      this.asked = null;
      // One that waits below the field must not come in beside this one.
      this.cut();
      const answer = await send();
      const isQuiet = !answer.ok && answer.code === 'cancelled' && answer.problem === null;
      // Sending took longer than the browser remembers a tap.
      if (isQuiet && hadToAsk && at === 'passkey' && !this.isLeft)
        return this.tell(at, problemOf('sent_now'), null);
      return await this.heed(at, answer, () => this.sendAgain(at, again));
    } catch {
      return this.stop(at, 'busy');
    } finally {
      this.ends();
    }
  }

  /** Ends a try before anything was sent. While there is a question it says so there, which covers the screen. */
  private stop(at: Tried, code: 'offline' | 'busy' | 'signing_out'): false {
    const why = problemOf(code);
    if (this.asked === null) return this.tell(at, why, null);
    this.asked = { ...this.asked, isStuck: true, why };
    return false;
  }

  /** Tries the same once more, after the fields were emptied. */
  private sendAgain(at: Tried, again: () => Promise<boolean>): Promise<boolean> {
    if (at === 'password') return this.attempt('password', () => this.signin.again());
    // The code is nowhere any more. Nothing was sent with it, so it is still good.
    if (at === 'code') return Promise.resolve(this.tell('code', problemOf('busy'), null));
    return again();
  }

  /**
   * Finds out whether anything would be lost, and asks about it. What a guest who is here has made is sent
   * first, if that can be.
   */
  private async isSettled(at: Tried, again: () => Promise<boolean>): Promise<boolean> {
    const { app } = this.p;
    const { closed } = this;
    const isStuck = this.asked !== null;
    // Until then the app has no store that could be asked.
    if (!(await app.finishSignOut())) return this.stop(at, 'signing_out');
    if (this.mayLose && app.phase === 'ready') await app.syncNow('change');
    const question = await this.unasked();
    if (this.isLeft || closed !== this.closed) return false;
    if (question === null) return true;
    this.asked = { ...question, isStuck };
    this.wanted = again;
    return false;
  }

  /** Looks for what would be lost that the person has not agreed to lose. */
  private unasked(): Promise<Question | null> {
    return this.p.app.store.read(async (store) => {
      const { identity } = await store.meta();
      if (identity !== null && identity.account !== null) return null;
      const kind = identity === null ? 'kept' : 'unsent';
      const items =
        kind === 'kept' ? (await store.outbox()).filter(isKept) : (await reviewList(store)).mine;
      const known = this.agreed?.kind === kind ? this.agreed.ids : [];
      if (items.every(({ id }) => known.includes(id))) return null;
      return {
        kind,
        ids: items.map(({ id }) => id),
        oldest: Math.min(...items.map((one) => one.queuedAt)),
        waiting: items.filter(({ reason }) => reason === null).length,
        ...{ isStuck: false, why: null },
      };
    });
  }

  /**
   * The way in for everything here. In the last moment before the one request leaves it looks once more
   * whether something would be lost that nobody was asked about, and then sends nothing.
   *
   * @param take Says whether it may go on, for what did not begin with a tap here.
   */
  private wayIn(take = (): boolean => true): Way {
    const { app } = this.p;
    const enter = async (ask: Parameters<Enter>[0]): Promise<Awaited<ReturnType<typeof ask>>> => {
      type R = Awaited<ReturnType<typeof ask>>;
      if (this.isLeft || !take()) return refusal('busy') as R;
      if (!(await app.finishSignOut())) return refusal('signing_out') as R;
      this.found = await this.unasked();
      if (this.isLeft || this.found !== null) return refusal('busy') as R;
      return app.enter(ask, this.agreed?.kind === 'kept' ? this.agreed.ids : []);
    };
    return { ...this.way, enter: enter as Enter };
  }

  /** Does what an answer asks for. It says whether the person is in. */
  private async heed(at: Tried, answer: Answer, again: () => Promise<boolean>): Promise<boolean> {
    const { found } = this;
    this.found = null;
    if (answer.ok) {
      await this.came(answer.body, at);
      return true;
    }
    if (this.isLeft) return false;
    if (found !== null) {
      this.asked = found;
      this.wanted = again;
      return false;
    }
    const { code } = answer;
    if (code === 'already_signed_in') {
      // The server says so of another account only. Whoever goes on without a word would take it for theirs.
      this.close();
      this.shownStep = 'taken';
      // The app does not know of it yet, or it would not be here.
      void this.p.app.syncNow('open');
      return false;
    }
    if (code === 'no_account' && at === 'password') {
      this.shownStep = 'unfinished';
      return false;
    }
    // Google may say so before it has looked at the password, and that would tell anybody that the email is
    // known.
    const told = code === 'disabled' ? 'wrong_login' : code;
    const problem = told === code ? answer.problem : problemOf('wrong_login');
    if (problem === null) return false;
    const isField = at !== 'passkey' && OF_THE_FIELD.includes(told);
    const next = 'next' in answer ? answer.next : null;
    if (at === 'login' && next === 'password') {
      this.shownStep = 'ways';
      return this.tell('password', problem, null, isField);
    }
    const isAgain =
      at === 'password' ? next === 'again' : at === 'passkey' && isPassing(code as Trouble);
    return this.tell(at, problem, isAgain ? again : null, isField && at !== 'login');
  }

  /** Says what went wrong. */
  private tell(at: Told['at'], problem: Problem, again: Told['again'], isField = false): false {
    this.said = { at, problem, isField, again };
    return false;
  }

  /** The person has read what the last screen says, and goes on. */
  heard(): void {
    const { app } = this.p;
    const account = app.identity?.account ?? null;
    if (this.news?.codes && account !== null) void unseenHeard(app.settings, account);
  }

  /** Sees to what comes after a sign-in: a word about the recovery codes, and the offer of a passkey. */
  private async came(body: SessionReply, at: Tried): Promise<void> {
    const { app, clock } = this.p;
    this.signin.forget();
    this.asked = null;
    // A sign-up that waits on this phone holds a name, an email and an invite, and nobody needs it now.
    await quietly(() => app.signup.clear());
    // Whoever left does not see the word any more, and hears it at the next start.
    if (this.isLeft) return;
    const usedCode = at === 'code';
    // Who has a code has seen them.
    const codes = usedCode
      ? null
      : await quietly(() => unseenCodes(app.settings, body.account.id, clock.now()));
    const offer = at !== 'passkey' && (await this.canKeep);
    if (usedCode || codes || offer) {
      this.news = { usedCode, codes: codes ?? null, offer };
      this.shownStep = 'in';
    } else this.isOver = true;
  }
}

/** Asks the store for something without which the person is in all the same. */
async function quietly<T>(ask: () => Promise<T>): Promise<T | null> {
  try {
    return await ask();
  } catch {
    return null;
  }
}
