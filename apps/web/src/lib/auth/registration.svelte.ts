// What stands behind the screen of an invite: whether the invite is good, the two ways to make an account with
// it, what the person is asked before one of them is gone, and the recovery codes, which are shown once. The
// password is a part of it only while it is sent; the invite and the codes are in memory and nowhere else, but
// for a sign-up that waits for its email, which SignupStore keeps.
import {
  parseWith,
  ResetSchema,
  type Clock,
  type InviteCheckReply,
  type SignupReply,
} from '@pitchkin/engine';
import type { App } from '../app/app.svelte';
import { linkPath, opened, type Link } from '../app/links';
import { lockWithin } from '../app/lock';
import { hold } from '../app/update.svelte';
import { within } from '../app/wipe';
import type { OutboxItem } from '../sync';
import { call, isLost, refusal, type Enter, type Trouble, type Way } from './api';
import { CODES_LOCK, codesSeen, earlierBy, mayBeIn } from './codes';
import { problemIn, problemOf, type AuthCode, type Problem } from './errors';
import type { FirebaseClient } from './firebase';
import { isName } from './names';
import { endPasskeys, passkeySignUp, type PasskeyAnswer } from './passkey';
import { checkPassword } from './password';
import { PasswordSignup, type SignupStep } from './signup';

/** Why an invite opens nothing. `invalid` is a link that never was one, or lost a part on its way. */
export type Dead = Exclude<InviteCheckReply['state'], 'valid'> | 'invalid';
/** What the screen shows. */
export type View =
  | { at: 'checking' | 'none' | 'form' | 'reset' | 'mailed' | 'over' }
  /** This phone turned out to be signed in to another account. */
  | { at: 'taken' }
  /** Nobody could say whether the invite is good. */
  | { at: 'unchecked'; problem: Problem }
  | { at: 'dead'; why: Dead }
  /** The person confirms their email. `mail` is what this phone knows of it. */
  | { at: 'verify'; email: string; needsPassword: boolean; mail: 'sent' | 'unsent' | 'unknown' }
  /** There may be an account already, so the person signs in. */
  | { at: 'signin'; problem: Problem }
  | { at: 'stopped'; problem: Problem }
  /** `isLate` says that the person wanted to give the sign-up up while the account was being made. */
  | { at: 'codes'; name: string; codes: readonly string[]; made: number; isLate: boolean };
/** What is under way. `look` is a look at the email that nobody asked for. */
export type Tried = 'passkey' | 'password' | 'tapped' | 'look' | 'resend' | 'cancel' | 'finish';
/** What went wrong with it, and what the button beside it does. */
export type Told = {
  at: Tried;
  problem: Problem;
  again: (() => Promise<boolean>) | null;
  /** Says that a new password may help. */
  canReset: boolean;
};
/** A field, and what is wrong with it. */
export type Wrong = Partial<Record<'name' | 'email' | 'password', Problem | 'missing'>>;
type Faults = { [Field in keyof Wrong]: Wrong[Field] | undefined };
/** What a guest made whose session has ended. It goes when somebody new comes in, so the person is asked. */
export type Kept = { ids: readonly string[]; oldest: number };

/** What it needs. */
export type RegistrationPorts = {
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
  firebase: FirebaseClient;
  clock: Clock;
  locale: () => string;
};

/** The invite with which the first account is made. Its holder signs in with a passkey only. */
const OWNER = 'owner';
/** How long the last button waits for the phone's own store, and a sign-up for the lock of the codes. */
const PATIENCE = 2_000;

/** Says whether a guest made a change, as `unsent.keptGuest` counts them where nobody is signed in. */
const isKept = ({ by, reason }: OutboxItem): boolean =>
  by.tag !== null && by.account === null && reason !== 'identity';

const keysOf = (...codes: AuthCode[]): string[] => codes.map((code) => problemOf(code).key);
/** The problems that are mended in a field, by the field. */
const FIELDS: readonly (readonly [keyof Wrong, string[]])[] = [
  ['name', keysOf('name_invalid')],
  ['email', keysOf('bad_email')],
  ['password', keysOf('short', 'long', 'breached', 'wrong_login', 'login_gone')],
];
/** The sign-up of an account: how it was made, and with which invite. */
type Made = { by: 'passkey' | 'password'; invite: string };
/** What nothing takes away: whatever comes, the person ends it. */
const ENDS: readonly View['at'][] = ['codes', 'over', 'taken'];
/** The problems after which the same can be tried again at once. */
const PASSING = keysOf('busy', 'offline', 'blocked', 'challenge_invalid');
const isPassing = ({ key }: Problem): boolean => PASSING.includes(key);

/** One invite on one screen. There is one try at a time, however often somebody taps. */
export class Registration {
  /** What the person typed, which outlasts every step but the last. */
  name = $state('');
  email = $state('');
  /** Which of the two forms is open. */
  isByPassword = $state(false);

  private readonly p: RegistrationPorts;
  /** The id in the address. */
  private readonly inviteId: string;
  private readonly signup: PasswordSignup;

  private shown = $state.raw<View>({ at: 'checking' });
  private tried = $state<Tried | null>(null);
  private said = $state.raw<Told | null>(null);
  private faults = $state.raw<Wrong>({});
  private asked = $state.raw<Kept | null>(null);
  private news = $state.raw<{ wait: number } | 'resent' | null>(null);

  private invite: { id: string; secret: string } | null = null;
  /** The link that it has looked at last. */
  private link: Link | null = null;
  private hasLooked = false;
  /** The look at the email that is under way, or the last one. */
  private glancing: Promise<unknown> = Promise.resolve();
  /** Counts the looks at an invite, so that a late answer to an earlier one says nothing. */
  private turn = 0;
  /** What the person agreed to lose. */
  private agreed: readonly string[] = [];
  /** What to do once the question is answered. */
  private wanted: (() => Promise<boolean>) | null = null;
  /** Counts the questions that were put away, so that what waited for one goes no further. */
  private closed = 0;
  /** What the last look before a request found that the person was not asked about. */
  private found: Kept | null = null;
  /** The sign-up whose codes are shown. */
  private made: Made = { by: 'passkey', invite: '' };
  /** Lets this page load again, and another tab speak of the codes. */
  private letGo: (() => void) | null = null;
  private isLeft = false;

  /**
   * Creates it; nothing is asked yet.
   *
   * @param id The id of the invite in the address, which may be anything.
   */
  constructor(p: RegistrationPorts, id: string) {
    this.p = p;
    this.inviteId = id;
    this.signup = new PasswordSignup({ ...p, ...this.wayIn(), state: () => p.app.signup });
  }

  /** What to show. */
  get view(): View {
    return this.shown;
  }
  /** What is under way. */
  get running(): Tried | null {
    return this.tried;
  }
  /** What went wrong last. */
  get told(): Told | null {
    return this.said;
  }
  /** What is wrong with the fields. */
  get wrong(): Wrong {
    return this.faults;
  }
  /** What the person has to decide before anything is sent. */
  get question(): Kept | null {
    return this.asked;
  }
  /** What became of the wish for another email: it is on its way, or can be asked for in some seconds. */
  get mailed(): { wait: number } | 'resent' | null {
    return this.news;
  }
  /** Says that this is the link of who runs the app. */
  get isOwner(): boolean {
    return this.inviteId === OWNER;
  }
  /** Says that somebody with an account is here, for whom an invite does nothing. */
  get isHere(): boolean {
    const { phase, identity } = this.p.app;
    const isIn = phase === 'ready' && identity !== null && identity.account !== null;
    return isIn && this.tried === null && !ENDS.includes(this.shown.at);
  }
  /** Says that a login is in memory, which is gone when the page loads again. */
  get hasLogin(): boolean {
    return this.shown.at === 'verify' && !this.shown.needsPassword;
  }
  /** Where the person goes when everything is done: to a link that they opened meanwhile, or to the start. */
  get next(): string {
    return opened.link === null ? '/' : linkPath(opened.link);
  }

  /** Takes the link that is open now, or none. While something is under way, and beside the codes, it does nothing. */
  look(link: Link | null): void {
    if (this.isHere || this.tried !== null || ENDS.includes(this.shown.at)) return;
    if (link !== null && link.kind === 'invite' && link.id === this.inviteId) {
      if (link !== this.link) void this.begin(link);
    } else if (!this.hasLooked) void this.begin(null);
  }

  /** Looks at the invite once more. */
  async again(): Promise<void> {
    if (this.tried !== null) return;
    this.turn += 1;
    await this.check(this.turn);
  }

  /** Shows the other form. */
  choose(isByPassword: boolean): void {
    if (this.tried !== null) return;
    this.isByPassword = isByPassword;
    this.clear();
  }

  /** Shows the form for a new password, or leads back from it. */
  open(at: 'form' | 'reset' | 'mailed'): void {
    if (this.tried !== null) return;
    this.clear();
    this.shown = { at };
  }

  /** Signs up with a passkey. Nothing may wait between the tap and this, or the browser opens no prompt. */
  passkey(): Promise<boolean> {
    const send = async (): Promise<boolean> => {
      const { invite } = this;
      if (invite === null) return false;
      const way = { ...this.wayIn(), clock: this.p.clock };
      const ask = (): Promise<PasskeyAnswer<SignupReply>> =>
        passkeySignUp(invite, this.name.trim(), way);
      const answer = await ask();
      if (answer.ok || answer.code !== 'challenge_invalid') return this.heedPasskey(answer);
      // The prompt was open for longer than the server waits. That is nobody's mistake, so it starts over.
      if (this.isLeft) return false;
      const second = await ask();
      // A browser may open no prompt that nobody tapped for; then there is a button.
      const isRefused = !second.ok && second.code === 'cancelled';
      return this.heedPasskey(isRefused ? answer : second);
    };
    return this.attempt('passkey', send, () => ({ name: this.nameFault() }));
  }

  /**
   * Signs up with an email and a password.
   *
   * @param password Gives the password that is in the field now.
   */
  password(password: () => string): Promise<boolean> {
    const send = async (): Promise<boolean> => {
      const { invite, name, email } = this;
      if (invite === null) return false;
      const given = { invite, name: name.trim(), email, password: password() };
      return this.heed(await this.signup.start(given));
    };
    return this.attempt('password', send, () => ({
      name: this.nameFault(),
      email: this.emailFault(),
      password: passwordFault(password()),
    }));
  }

  /**
   * Goes on, because the person says that they tapped the link in the email.
   *
   * @param password Gives the password when it is asked for, because the phone has no login any more.
   */
  tapped(password: () => string | undefined): Promise<boolean> {
    // The look that is under way does the same. From now on the person waits for it.
    if (this.tried === 'look') this.tried = 'tapped';
    const send = async (): Promise<boolean> => this.heed(await this.signup.tapped(password()));
    return this.attempt('tapped', send, () => (password() === '' ? { password: 'missing' } : {}));
  }

  /** Looks by itself whether the email is confirmed, when the person comes back to the page. */
  async glance(): Promise<void> {
    // It asks nothing and says nothing: nobody has tapped.
    if (this.isHere || !this.hasLogin || !this.p.app.online || this.asked !== null || this.mayLose)
      return;
    if (this.tried !== null) return;
    this.glancing = this.attempt('look', async () => this.heed(await this.signup.tapped()));
    await this.glancing;
  }

  /** Sends the email once more. */
  resend(): Promise<boolean> {
    return this.attempt('resend', async () => this.heed(await this.signup.resend()));
  }

  /** Gives the sign-up up, and leads back to the form with what was typed. */
  another(): Promise<boolean> {
    return this.drops(async () => {
      const { invite } = this;
      await this.signup.cancel();
      if (invite === null) return false;
      // Only from now on nothing else keeps it, and a page that loads again would have lost it.
      const link = { kind: 'invite', ...invite } as const;
      opened.put(link);
      this.isByPassword = true;
      await this.begin(link);
      return true;
    });
  }

  /** Ends the sign-up for good, because the person changed their mind: nothing of it stays on this phone. */
  cancel(): Promise<boolean> {
    return this.drops(async () => {
      await this.signup.cancel();
      this.shown = { at: 'over' };
      return true;
    });
  }

  /**
   * Gives the sign-up up, also when the person taps while the app looks by itself. Nobody can call that look
   * back, and it may be making the account: the tap waits for it, and an account that is there is not given up.
   */
  private async drops(send: () => Promise<boolean>): Promise<boolean> {
    if (this.tried === 'look') {
      this.tried = 'cancel';
      await this.glancing;
      if (this.shown.at !== 'verify') return false;
    }
    return this.attempt('cancel', send);
  }

  /** Goes on with what was tried: the person agrees to lose what the question is about. */
  async agree(): Promise<void> {
    if (this.asked === null || this.tried !== null) return;
    this.agreed = this.asked.ids;
    this.asked = null;
    await this.wanted?.();
  }

  /** Puts the question away. Nothing is sent, and nothing is lost. */
  close(): void {
    this.closed += 1;
    this.asked = null;
    this.wanted = null;
  }

  /** Takes back that the person agreed to lose something, as when the page is hidden for good. */
  forget(): void {
    this.agreed = [];
    this.close();
  }

  /** Ends everything, because the person has their codes. They are nowhere on this phone any more. */
  async finish(): Promise<void> {
    if (this.shown.at !== 'codes' || this.tried !== null) return;
    this.tried = 'finish';
    // With a note that stays the person reads one sentence too many, which harms nobody.
    await quietly(() => within(PATIENCE, codesSeen(this.p.app.settings, this.made)));
    this.shown = { at: 'over' };
    this.tried = null;
    this.release();
  }

  /** Ends everything, because the person leaves the screen. What was sent already the app sees to. */
  leave(): void {
    this.isLeft = true;
    this.turn += 1;
    endPasskeys();
    // A link that somebody opened meanwhile belongs to the next screen.
    if (opened.link === this.link) opened.clear();
    if (this.tried === null) this.release();
    // After an answer that was lost, one round decides who is here.
    if (this.p.app.asking) this.p.app.askWho();
  }

  /** Says at once whether there may be something to ask, before anything is looked up. */
  private get mayLose(): boolean {
    const { phase, unsent } = this.p.app;
    // What a guest made who is here goes along: a new account has no name in any group yet.
    return phase !== 'ready' && unsent.keptGuest > 0 && this.agreed.length === 0;
  }

  private nameFault(): Problem | 'missing' | undefined {
    const name = this.name.trim();
    if (name === '') return 'missing';
    return isName(name) ? undefined : problemOf('name_invalid');
  }

  private emailFault(): Problem | 'missing' | undefined {
    const email = this.email.trim();
    if (email === '') return 'missing';
    // The server's own rule, by which it would only say that something is wrong with the request.
    return parseWith(ResetSchema.entries.email, email).ok ? undefined : problemOf('bad_email');
  }

  /** Takes note of what is wrong with the fields, and says whether nothing is. */
  private isGood(faults: Faults): boolean {
    const all = Object.entries(faults).filter(([, fault]) => fault !== undefined);
    this.faults = Object.fromEntries(all) as Wrong;
    return all.length === 0;
  }

  /** Forgets what was said last. */
  private clear(): void {
    this.said = null;
    this.faults = {};
    this.news = null;
  }

  /** Finds the sign-up that waits on this phone, or looks at the invite of a link. */
  private async begin(link: Link | null): Promise<void> {
    this.hasLooked = true;
    this.link = link;
    this.turn += 1;
    const { turn } = this;
    this.clear();
    this.shown = { at: 'checking' };
    const { app, clock } = this.p;
    const state = await quietly(() => app.signup.get(clock.now()));
    if (turn !== this.turn) return;
    // Only at its own address: who opens another invite may be somebody else, and must not see whose this is.
    if (state?.invite.id === this.inviteId) {
      ({ invite: this.invite, name: this.name, email: this.email } = state);
      const step = await this.signup.resume();
      if (turn !== this.turn) return;
      if (step?.at === 'verify') {
        this.waits(step, 'unknown');
        return;
      }
    }
    if (link === null) {
      this.shown = { at: 'none' };
      return;
    }
    this.invite = { id: link.id, secret: link.secret };
    await this.check(turn);
  }

  /** Asks the server what the invite is worth. */
  private async check(turn: number): Promise<void> {
    const { invite } = this;
    const { app } = this.p;
    this.clear();
    if (invite === null) return;
    this.shown = { at: 'checking' };
    const answer = app.online
      ? await call<InviteCheckReply>('POST', '/api/invites/check', invite)
      : refusal('offline');
    const earlier =
      answer.ok && answer.body.state === 'used'
        ? await earlierBy(() => app.settings, invite.id)
        : null;
    if (turn !== this.turn) return;
    if (!answer.ok && answer.code !== 'invite_invalid') {
      this.shown = { at: 'unchecked', problem: problemIn(answer) };
      return;
    }
    const why = answer.ok ? answer.body.state : 'invalid';
    if (why === 'valid') {
      this.shown = { at: 'form' };
      return;
    }
    // There is nothing more to do with it.
    forgetInvite();
    this.shown =
      earlier === null
        ? { at: 'dead', why }
        : { at: 'signin', problem: problemOf(unsureOf(earlier)) };
  }

  /**
   * Tries something, once there is nothing left to ask.
   *
   * @param at What it is.
   * @param send Does it, and says whether it has worked.
   * @param faults Finds what is wrong with the fields. Then nothing is asked, and nothing sent.
   */
  private async attempt(
    at: Tried,
    send: () => Promise<boolean>,
    faults: () => Faults = () => ({}),
  ): Promise<boolean> {
    if (this.tried !== null || this.isLeft) return false;
    this.tried = at;
    // Somebody may be at a prompt for longer than the page would wait. A look comes by itself, again and again.
    const letGo = at === 'look' ? undefined : hold('session');
    if (at !== 'look') this.clear();
    // A look by itself says nothing, and whoever taps wants to hear something.
    const again = (): Promise<boolean> =>
      at === 'look' ? this.tapped(() => undefined) : this.attempt(at, send, faults);
    try {
      if (!this.isGood(faults())) return false;
      if (!this.p.app.online && at !== 'cancel') return this.tell(problemOf('offline'), again);
      const isEntry = at === 'password' || at === 'tapped' || at === 'passkey';
      // Between the tap and a passkey nothing may wait, unless there is something to ask.
      const mayWait = this.mayLose || at === 'password' || at === 'tapped';
      if (isEntry && mayWait && !(await this.isSettled(again))) return false;
      this.wanted = again;
      return await send();
    } catch {
      return this.tell(problemOf('busy'), again);
    } finally {
      if (this.shown.at !== 'codes' || this.isLeft) this.release();
      letGo?.();
      this.tried = null;
    }
  }

  /** Finds out whether anything would be lost, and asks about it. */
  private async isSettled(again: () => Promise<boolean>): Promise<boolean> {
    const { closed } = this;
    // Until then the app has no store that could be asked.
    if (!(await this.p.app.finishSignOut())) return this.tell(problemOf('signing_out'), again);
    const question = await this.unasked();
    if (this.isLeft || closed !== this.closed) return false;
    if (question === null) return true;
    this.asked = question;
    this.wanted = again;
    return false;
  }

  /** Looks for what would be lost that the person has not agreed to lose. */
  private unasked(): Promise<Kept | null> {
    return this.p.app.store.read(async (store) => {
      const { identity } = await store.meta();
      if (identity !== null) return null;
      const items = (await store.outbox()).filter(isKept);
      if (items.every(({ id }) => this.agreed.includes(id))) return null;
      return {
        ids: items.map(({ id }) => id),
        oldest: Math.min(...items.map((one) => one.queuedAt)),
      };
    });
  }

  /**
   * The way in for both. In the last moment before the one request leaves it looks once more whether
   * something would be lost that nobody was asked about, and then sends nothing. From here on until the person
   * is done with the codes, the page does not load again and no other tab says that nobody saw them.
   */
  private wayIn(): Way {
    const { app } = this.p;
    const enter = async (ask: Parameters<Enter>[0]): Promise<Awaited<ReturnType<typeof ask>>> => {
      type R = Awaited<ReturnType<typeof ask>>;
      if (this.isLeft) return refusal('busy') as R;
      if (!(await app.finishSignOut())) return refusal('signing_out') as R;
      this.found = await this.unasked();
      if (this.isLeft || this.found !== null) return refusal('busy') as R;
      await this.keep();
      return app.enter(ask, this.agreed, true);
    };
    return {
      enter: enter as Enter,
      finishSignOut: () => app.finishSignOut(),
      settings: () => app.settings,
    };
  }

  /** Keeps the page and the lock of the codes. */
  private async keep(): Promise<void> {
    // One try may ask twice, with a new token.
    if (this.letGo !== null) return;
    const letGo = hold('codes');
    this.letGo = letGo;
    const unlock = await lockWithin(CODES_LOCK, PATIENCE);
    this.letGo = () => {
      letGo();
      unlock?.();
    };
  }

  private release(): void {
    this.letGo?.();
    this.letGo = null;
  }

  /** Asks about what the last look found. It says whether there was anything. */
  private asksNow(): boolean {
    const { found } = this;
    this.found = null;
    if (found === null || this.isLeft) return false;
    this.asked = found;
    return true;
  }

  /** Does what the answer to a passkey asks for. It says whether there is an account. */
  private async heedPasskey(answer: PasskeyAnswer<SignupReply>): Promise<boolean> {
    if (answer.ok) {
      const { codes, account } = answer.body;
      return this.came(codes, account.name, { by: 'passkey', invite: this.invite?.id ?? '' });
    }
    if (this.asksNow() || this.isLeft) return false;
    const { code, unsure, problem } = answer;
    if (code === 'already_signed_in') return this.isIn();
    if (code === 'invite_invalid' && unsure === false) {
      // It was good when the screen opened. The server can say what has become of it.
      await this.check(this.turn);
      return this.shown.at === 'form' && problem !== null && this.tell(problem);
    }
    if (problem === null) return false;
    if (unsure !== false) {
      return this.signsIn(problem);
    }
    if (code === 'unsupported' && this.isOwner) return this.tell(problemOf('owner_unsupported'));
    return this.tell(
      problem,
      isPassing(problem) || isLost(code as Trouble) ? () => this.passkey() : null,
    );
  }

  /** Does what a step of the sign-up with a password asks for. It says whether there is an account. */
  private async heed(step: SignupStep): Promise<boolean> {
    if (step.at === 'done')
      return this.came(step.codes, step.name, { by: 'password', invite: step.invite });
    if (this.asksNow() || this.isLeft) return false;
    if (step.at === 'verify') return this.waits(step);
    const { problem } = step;
    if (step.go === 'home') return this.isIn();
    if (step.go === 'signin') {
      return this.signsIn(problem);
    }
    if (this.tried === 'password') {
      if (step.go === 'reset') return this.tell(problem, null, true);
      return this.blames(problem) || this.tell(problem, this.wanted);
    }
    this.shown = { at: 'stopped', problem };
    return false;
  }

  /** Shows that the email has to be confirmed. */
  private waits(
    { email, needsPassword, problem, wait }: Extract<SignupStep, { at: 'verify' }>,
    mail?: 'unknown',
  ): boolean {
    const before = this.shown.at === 'verify' ? this.shown.mail : 'unknown';
    const isMail = this.tried === 'password' || this.tried === 'resend';
    const isSent = problem === undefined && wait === undefined;
    const now = isMail && isSent ? 'sent' : this.tried === 'password' ? 'unsent' : before;
    this.shown = { at: 'verify', email, needsPassword, mail: mail ?? now };
    // The phone keeps the invite with the sign-up now.
    forgetInvite();
    if (this.tried === 'resend' && isSent) this.news = 'resent';
    if (wait !== undefined) this.news = { wait };
    // Nobody asked, and what the person has to do has not changed.
    if (problem === undefined || (this.tried === 'look' && !needsPassword)) return isMail && isSent;
    if (needsPassword && this.blames(problem)) return false;
    return this.tell(problem, isPassing(problem) ? this.wanted : null);
  }

  /** Says at a field what is wrong with it. It gives true when a field is to blame. */
  private blames(problem: Problem): boolean {
    const [field] = FIELDS.find(([, keys]) => keys.includes(problem.key)) ?? [];
    if (field !== undefined) this.faults = { [field]: problem };
    return field !== undefined;
  }

  /** Says what went wrong. */
  private tell(problem: Problem, again: Told['again'] = null, canReset = false): false {
    const at = this.tried;
    if (at !== null) this.said = { at, problem, again, canReset };
    return false;
  }

  /** Leads to the sign-in, because there may be an account by now. */
  private signsIn(problem: Problem): false {
    this.shown = { at: 'signin', problem };
    // Nothing is sent again from there, so the app may ask at once. The session of an answer that was lost
    // may have come, and then the person is in and has to hear of their codes.
    if (this.p.app.asking) this.p.app.askWho();
    return false;
  }

  /** Somebody is in, which the app does not know yet, or it would not be here. It says whether that is this person. */
  private async isIn(): Promise<boolean> {
    const invite = this.invite?.id ?? '';
    // Their own sign-up, whose answer was lost. Anybody else must hear that this account is not theirs.
    const isTheirs = await quietly(() => mayBeIn(this.p.app.settings, invite));
    void this.p.app.syncNow('open');
    forgetInvite();
    this.shown = { at: isTheirs === true ? 'over' : 'taken' };
    return isTheirs === true;
  }

  /** Shows the codes. */
  private came(codes: readonly string[], name: string, made: Made): true {
    this.asked = null;
    this.made = made;
    const isLate = this.tried === 'cancel';
    this.shown = { at: 'codes', name, codes, made: this.p.clock.now(), isLate };
    if (!this.isLeft) forgetInvite();
    // A sign-up that waits on this phone holds a name, an email and an invite, and nobody needs it now. It
    // takes its login along, which nobody has confirmed.
    if (made.by === 'passkey') void quietly(() => this.signup.cancel());
    return true;
  }
}

/** Forgets an invite that is open. A group's link stays: somebody opened it meanwhile and wants to go there. */
function forgetInvite(): void {
  if (opened.link?.kind === 'invite') opened.clear();
}

/** Says what is wrong with a new password. */
function passwordFault(password: string): Problem | 'missing' | undefined {
  if (password === '') return 'missing';
  const length = checkPassword(password);
  return length === 'ok' ? undefined : problemOf(length);
}
/** The problem of a person whose account may be there, by the way it was made. */
const unsureOf = (by: 'passkey' | 'password'): AuthCode =>
  by === 'passkey' ? 'signup_unsure' : 'password_unsure';

/** Asks the phone for something without which the person can go on all the same. */
async function quietly<T>(ask: () => Promise<T>): Promise<T | null> {
  try {
    return await ask();
  } catch {
    return null;
  }
}
