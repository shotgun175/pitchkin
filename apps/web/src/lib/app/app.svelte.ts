import type { AccountSet, Clock, PhoneOp, Rng, SyncConfig } from '@pitchkin/engine';
import { liveQuery } from 'dexie';
import { DB_NAME, openDb, type PitchkinDb } from '../db/schema';
import { peekUnsent } from '../db/peek';
import { claimCodes, otherAsks } from '../auth/codes';
import { SettingsStore, SignupStore, type Settings } from '../db/settings';
import { isFullError } from '../db/errors';
import { DexieStore } from '../db/store';
import { systemClock } from '../ports/clock';
import { log } from '../ports/logger';
import { systemRng } from '../ports/rng';
import {
  PushNotices,
  pushOwner,
  realBrowser,
  type NoticesAnswer,
  type PushBrowser,
} from '../push/browser';
import {
  dueAt,
  enqueue,
  OUTBOX_LOCK,
  QueueError,
  retry,
  SYNC_LOCK,
  SyncClient,
  takeDiscarded,
  type Identity,
  type LocalStore,
  type Reply,
  type ReviewList,
  type SyncOutcome,
  type Transport,
  type Trigger,
} from '../sync';
import { answerOf, type ChangeAnswer } from './change';
import { CHANNEL, type Told, type WhyWiped } from './channel';
import { cspDiag } from './diag';
import { AppError } from './error';
import { GaveUp } from './gave-up';
import {
  beginLeaving,
  emptyPhone,
  isCertain,
  isLeaving,
  leavePhone,
  type ExitPorts,
  type Loss,
} from './exits';
import { leave } from './leave.svelte';
import { opened } from './links';
import { hasLocks, realLimit, webLock, type Limit } from './lock';
import { keepGone, readLook, type Look } from './look';
import { goHome, isPageSeen, watchPage, watchReturn, type PageEvent } from './page';
import { Pending } from './pending.svelte';
import { LOST, Question, type Entry } from './question.svelte';
import { server, watchScreens } from './ask';
import { Triggers, type Ended } from './triggers';
import { dropItem, dropNobodys, unsentOf, type Taken, type Unsent } from './unsent';
import { forceUpdate, hold, update } from './update.svelte';

import { dropReceipts, hasMarker, yieldMarker } from './wipe';

export { AppError, type ChangeAnswer };

/** Where the app is: which screens there are to show. */
export type Phase = 'booting' | 'signed_out' | 'ready' | 'ending' | 'ended' | 'broken';
/**
 * Why nobody is signed in, or why the page has ended: the phone was signed out from elsewhere or in another
 * tab, the browser emptied its storage, or a sign-out is made that the server does not know of yet. After
 * `unfinished` the phone does not remember that, so the person has to open the app with a network once more.
 * While a sign-out is `pending` it says what that waits for: `offline`, or an `other_tab` that holds
 * something of the app. An app that is `broken` cannot use the `storage`, or the browser has no `locks`.
 * After `unsure` the answer to a sign-in was lost before this start, and then nobody was signed in.
 */
type Reason =
  | 'expired'
  | 'unsure'
  | WhyWiped
  | 'emptied'
  | 'offline'
  | 'unfinished'
  | 'storage'
  | 'locks'
  | null;

/** What the app needs of the page around it; each has the real one as its default. */
export type AppPorts = {
  /** The name of the database. */
  name: string;
  clock: Clock;
  /** Calls a function after a time, and gives what takes that back. */
  after: (ms: number, fn: () => void) => () => void;
  /** Waits. */
  pause: (ms: number) => Promise<void>;
  /** Ends what takes too long, by the time that really passes. */
  limit: Limit;
  rng: Rng;
  version: string;
  transport: Transport;
  /** Ends the requests of this page that were sent for a session that is over. */
  drop: () => void;
  diag: () => { csp: number; dirs: Record<string, number> } | null;
  isOnline: () => boolean;
  isVisible: () => boolean;
  reload: () => void;
  /** Leaves this page for the start of the app. */
  home: () => void;
  /** Settles when nobody would lose what they type if the page loaded again. */
  upgrade: () => Promise<void>;
  /** Gets the new version, which alone can read what the server has. */
  forceUpdate: () => Promise<void>;
  /** Keeps the page from loading again until the function that it gives is called. */
  hold: (why: 'session') => () => void;
  /** The part of the browser that has to do with notices. */
  push: PushBrowser;
};

/** How often what goes by the time is worked out anew. */
const MINUTE = 60_000;
/** How long another tab may be at the first round before this one stops waiting for it. */
const OTHERS = 30_000;
/** The ends of a round that can mean that the server took nothing. Whether it answered says the count. */
const UNANSWERED: ReadonlySet<SyncOutcome['status']> = new Set([
  'offline',
  'waiting',
  'maintenance',
]);
const isSame = (a: Identity | null, b: Identity | null): boolean =>
  a?.tag === b?.tag && a?.account === b?.account;

/** The ports of the running app. */
function realPorts(): AppPorts {
  return {
    name: DB_NAME,
    clock: systemClock,
    after: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    pause: (ms) => new Promise((done) => setTimeout(done, ms)),
    limit: realLimit,
    rng: systemRng,
    version: __PK_CONFIG__.version,
    transport: server,
    drop: () => server.drop(),
    diag: cspDiag((window.__pkCsp as Record<string, number> | undefined) ?? {}),
    isOnline: () => navigator.onLine,
    isVisible: isPageSeen,
    reload: () => update.reload(),
    home: goHome,
    upgrade: () => update.free(),
    forceUpdate,
    hold,
    push: realBrowser,
  };
}

/** The running app: it opens the database, keeps the phone and the server the same, and knows who is here. */
export class App {
  private readonly p: AppPorts;
  private readonly triggers: Triggers;
  private readonly question: Question;
  private readonly pendingOut: Pending;
  private readonly push: PushNotices;
  private channel: BroadcastChannel | null = null;
  private readonly letGoOf: (() => void)[] = [];

  private shownPhase = $state<Phase>('booting');
  private shownReason = $state<Reason>(null);
  private isOnline = $state(true);
  private lastOutcome = $state.raw<SyncOutcome | null>(null);
  private isFull = $state(false);
  private lostCount = $state(0);
  private strandedCount = $state<number | null>(null);
  private readonly gaveUp = new GaveUp();
  private undroppedCount = $state(0);
  /** Says that the server has answered since somebody came, so what is nobody's by now stays so. */
  private isSettled = $state(false);
  /** How often a round found somebody whose sign-up had lost its answer, and the recovery codes with it. */
  private claimed = $state(0);
  /** Says that the first round has ended since somebody came or since the start, whatever came of it. */
  private hasTried = $state(false);
  /** Says that the last round found another tab at it, whose answer is still to come. */
  private isOthers = false;
  /** The number of sign-ins when the round that runs began; null when none runs. */
  private roundSince: number | null = null;
  /** Lets go of the end of the wait for another tab. */
  private dropWait = (): void => undefined;
  private seen = $state.raw<Look | null>(null);
  /** Counts the minutes that somebody watches. */
  private minutes = $state(0);
  /** Says that this page began while the answer to a sign-in was missing. */
  private beganUnsure = $state(false);
  /** How many changes the phone held before it was emptied. */
  private held = 0;
  private isEmptied = false;
  private opened = $state.raw<ReturnType<App['connect']>>();

  private started: Promise<void> | null = null;
  /** Counts the looks at the store. */
  private looks = 0;
  /** How many rounds, changes and sign-ins are under way; they say themselves what they lead to. */
  private working = 0;
  /** How many sign-ins have ended on this phone, in any tab. */
  private signIns = 0;
  private heardCount = $state(0);
  /** Says that the server has said that nobody is signed in. */
  private isSignedOut = false;
  /** Counts the syncs that got an answer. */
  private answers = 0;
  /** Says that the server signed this phone out for good. */
  private isRevoked = false;
  private isRevoking = false;
  /** The tag of the device of which that was said; null when nobody can say. */
  private revokedTag: string | null = null;
  /** Says that this tab has begun to use the database, so that a wipe is for it too. */
  private isUsing = false;
  /** Says that this tab has heard why the phone was emptied. A later word is about somebody else. */
  private isTold = false;
  /** The marker of the sign-out for which another tab has emptied the phone; null when none has said so. */
  private toldMark: string | null = null;
  private isClosed = false;
  /** Says that the page is to load again as soon as there is a network. */
  private isLoadDue = false;
  private readonly counted = $derived.by((): Unsent => {
    const { seen } = this;
    const isIn = seen !== null && seen.meta.identity !== null;
    const { review = NOTHING, items = [] } = seen ?? {};
    const all = unsentOf(review, items, isIn, this.time);
    // Until the server has answered, some of it may still turn out to be theirs.
    const isEarly = this.shownPhase === 'ready' && !this.isSettled;
    return isEarly ? { ...all, nobodys: { count: 0, oldest: null } } : all;
  });

  /** Creates the app; it does nothing before `start`. */
  constructor(ports: Partial<AppPorts> = {}) {
    this.p = { ...realPorts(), ...ports };
    const { clock, rng, after, isVisible } = this.p;
    this.isOnline = this.p.isOnline();
    this.opened = this.connect();
    this.triggers = new Triggers({
      clock,
      rng,
      after,
      isVisible,
      isOnline: () => this.p.isOnline(),
      hasUnsent: () => this.unsent.waiting > 0,
      meta: () => this.store.meta(),
      round: () => this.round(),
      who: () => (this.identity !== null ? 'here' : this.isSignedOut ? 'nobody' : 'unknown'),
    });
    this.question = new Question({
      ...this.p,
      client: () => this.now.client,
      asked: async () => (await this.store.meta()).asked,
      look: () => this.look(),
      work: (fn) => this.work(fn),
      stop: () => this.triggers.stop(),
      goOn: (isNews) => this.goOn(isNews),
      gives: async (ids) => this.gaveUp.ask(ids, (await this.store.meta()).identity),
      came: () => {
        this.voidAll();
        // Before it is stored who is here: from then on another tab could send them.
        this.gaveUp.settle();
      },
      welcome: (before) => this.welcome(before),
      left: () => (this.isSignedOut = false),
      failed: (error) => {
        if (!this.isOver()) this.noteFull(error);
      },
    });
    this.pendingOut = new Pending({
      ...this.p,
      exits: () => this.exits(),
      isOver: () => this.isOver(),
      waits: (why) => {
        // Nothing may be stored on a phone that is about to be emptied.
        this.now.db.close();
        this.show('signed_out', why);
      },
      cleaned: () => void this.loadAnew(),
      restart: async () => {
        this.show('signed_out');
        await this.open();
      },
      broke: () => this.breakDown('storage'),
    });
    this.push = new PushNotices({
      browser: this.p.push,
      settings: () => this.settings,
      send: async (r) => {
        const reply = await this.send(r);
        this.endIfRevoked();
        return reply;
      },
      who: () => this.identity,
      isOnline: () => this.p.isOnline(),
    });
  }

  /** Which screens there are to show. */
  get phase(): Phase {
    return this.shownPhase;
  }
  /** Why nobody is signed in, or why the page has ended. */
  get reason(): Reason {
    return this.shownReason;
  }
  /** Who is here. */
  get identity(): Identity | null {
    return this.seen?.meta.identity ?? null;
  }
  /** What the account of the person who is here says of them. */
  get profile(): AccountSet['profile'] | null {
    return this.seen?.meta.set?.profile ?? null;
  }
  /** What the server says to every phone. */
  get config(): SyncConfig | null {
    return this.seen?.meta.config ?? null;
  }
  /** Whether there is a network. */
  get online(): boolean {
    return this.isOnline;
  }
  /** How the last round of this tab ended. */
  get last(): SyncOutcome | null {
    return this.lastOutcome;
  }
  /** How many changes were given up since the person last said that they know. */
  get discarded(): number {
    return this.seen?.meta.discarded ?? 0;
  }
  /** The changes that are only on this phone. */
  get unsent(): Unsent {
    return this.counted;
  }
  /** Says that the phone has no room left for what the app wants to keep. */
  get full(): boolean {
    return this.isFull;
  }
  /** Says that a sign-out was begun that the server does not know of yet; until then nobody can come in. */
  get pending(): boolean {
    return this.pendingOut.isOn;
  }
  /** How many changes were deleted unsent, as far as this tab knows, when the page ended by itself. */
  get lost(): number {
    return this.lostCount;
  }
  /** How many unsent changes are still on the phone when the app is broken; null when nobody can say. */
  get stranded(): number | null {
    return this.strandedCount;
  }
  /**
   * How many changes that the person gave up are still here: the store did not delete them yet, and then
   * nothing is sent until it has, or nobody can say whether the request worked for which they were given
   * up. Those stay unsent until the next request to come in, whose choice counts then, or until they are
   * removed.
   */
  get undropped(): number {
    return this.undroppedCount;
  }
  /** Says that nobody can type now, because a question about who is here is open. */
  get asking(): boolean {
    return this.question.isHere;
  }
  /**
   * Says whether a form can be saved now. It cannot when nobody is here, nor while nobody can say who is:
   * a tab asks for it, or this page began while the answer to a sign-in was missing.
   */
  get canSave(): boolean {
    const isOpen = this.beganUnsure && this.seen?.meta.asked === true;
    return this.shownPhase === 'ready' && !this.asking && !isOpen;
  }
  /** Says whether the server has answered since somebody came, or since the start. */
  get answered(): boolean {
    return this.isSettled;
  }
  /** How many rounds of this tab have brought an answer. One more says that the phone has news of its groups. */
  get heard(): number {
    return this.heardCount;
  }
  /** Says whether that first round has ended, or could not even begin: nobody has to wait for it now. */
  get tried(): boolean {
    return this.hasTried;
  }
  /** The groups with changes that the server refused, the one of the first change first. */
  get refusedIn(): readonly string[] {
    const refused = this.seen?.review.mine.filter(({ reason }) => reason !== null) ?? [];
    return refused.map(({ g }) => g).filter((g, n, all) => all.indexOf(g) === n);
  }
  /** The time, for what a screen says of it. It moves only while somebody calls for it with `watchTime`. */
  get time(): number {
    void this.minutes;
    return this.p.clock.now();
  }
  /** The phone's copy. */
  get store(): DexieStore {
    return this.now.store;
  }

  /** Counts the people whose recovery codes were lost as far as the app knows; the frame looks for the word then. */
  get lostCodes(): number {
    return this.claimed;
  }
  /** The settings of the app on this phone. */
  get settings(): SettingsStore {
    return this.now.settings;
  }
  /** The sign-up that was begun on this phone. Like the settings, it can be read when no sign-out waits. */
  get signup(): SignupStore {
    return this.now.signup;
  }

  /** Opens the database, shows what is there, and starts the first round. */
  start(): Promise<void> {
    this.started ??= this.boot();
    return this.started;
  }

  /**
   * Works out every minute anew what goes by the time, until the function that it gives is called.
   *
   * @param first In how many milliseconds it does so for the first time.
   */
  watchTime(first = MINUTE): () => void {
    let drop = (): void => undefined;
    const wait = (ms: number): void => {
      drop = this.p.after(ms, () => {
        this.minutes += 1;
        wait(MINUTE);
      });
    };
    wait(first);
    return () => drop();
  }

  /** When the next round may start; 0 when nothing holds it back. A tap does not start one before. */
  get nextTry(): number {
    const { time, seen } = this;
    const at = seen === null ? time : dueAt(seen.meta, 'visible', time);
    return at > time ? at : 0;
  }

  /** Asks for a round, as when the person pulls the page down. */
  syncNow(trigger: Trigger): Promise<void> {
    return this.triggers.fire(trigger);
  }

  /**
   * Keeps a new thing that somebody made, and sends it as soon as that can be. It resolves once the thing
   * is on the disk, and rejects when it is not: the form then keeps what was typed.
   */
  async create(op: PhoneOp): Promise<void> {
    if (this.shownPhase !== 'ready' || this.asking) throw new AppError('not_ready');
    const me = this.identity;
    if (op.k === 'group.create' && me?.account == null) throw new AppError('guest');
    const plain = $state.snapshot(op) as PhoneOp;
    const { store } = this;
    await this.withQueue(async () => {
      // A sign-out counts what waits under this lock: later than that nothing may be added.
      if (await isLeaving()) throw new AppError('signing_out');
      // Somebody else may have come in another tab since the form was opened.
      if (!isSame((await store.meta()).identity, me)) throw new AppError('identity');
      await enqueue(store, plain, this.p.clock.now());
    });
    // It is kept by now, whatever becomes of the number that is shown.
    await this.look().catch(() => undefined);
    void this.triggers.fire('change');
  }

  /** Makes a change that only the server can take, and says what came of it. */
  async change(op: PhoneOp): Promise<ChangeAnswer> {
    if (this.shownPhase !== 'ready' || (await this.isAsked())) return { ok: false, why: 'later' };
    if (!this.p.isOnline()) return { ok: false, why: 'offline' };
    const me = this.identity;
    const plain = $state.snapshot(op) as PhoneOp;
    // It rejects when the store went away meanwhile, and then nobody can say.
    return this.work<ChangeAnswer>(async (before) => {
      if (!isSame(before.meta.identity, me)) return { ok: false, why: 'later' };
      const answer = await this.tryTo(() => this.now.client.sendNow(plain));
      const problem = answer !== null && 'problem' in answer ? answer.problem : null;
      await this.settle(before, statusOf(problem));
      const isThere = this.phase === 'ready' && (await this.store.group(op.g)) !== null;
      return answer === null ? { ok: false, why: 'later' } : answerOf(plain, answer, isThere);
    }).catch((): ChangeAnswer => ({ ok: false, why: 'later' }));
  }

  /** Says whether a tab asks who is here, also when the store cannot say it. */
  private isAsked(): Promise<boolean> {
    return this.question.isOpen().catch(() => true);
  }

  /** Brings older changes of a group; `more` says whether there are still older ones. */
  async history(g: string): Promise<{ more: boolean } | { problem: string }> {
    if (this.shownPhase !== 'ready' || (await this.isAsked())) return { problem: 'busy' };
    return this.work(async (before) => {
      const answer = await this.tryTo(() => this.now.client.history(g));
      const problem = answer !== null && 'problem' in answer ? answer.problem : null;
      await this.settle(before, statusOf(problem));
      return answer ?? { problem: 'no_space' };
    }).catch(() => ({ problem: 'no_space' }));
  }

  /**
   * Takes a change back that was not sent yet, and whatever needs it. `unsure` says how many of them may
   * have been sent already: those come back if they were.
   */
  async remove(id: string): Promise<Taken> {
    const item = (await this.store.outbox()).find((each) => each.id === id);
    if (item !== undefined && item.tries > 0 && item.reason === null)
      await this.triggers.fire('change');
    return this.withBoth(() => dropItem(this.store, id));
  }

  /** Takes out all of which nobody can say who made it, and says how many changes went. */
  removeNobodys(): Promise<number> {
    return this.withBoth(() => dropNobodys(this.store));
  }

  /** Lets a refused change wait again, and says whether it does: some refusals never pass. */
  async sendAgain(id: string): Promise<boolean> {
    const isWaiting = await this.withQueue(() => retry(this.store, id));
    await this.look();
    if (isWaiting) void this.triggers.fire('change');
    return isWaiting;
  }

  /**
   * Takes a group that is not on the phone any more from the list, with the changes in it that the person
   * was told of. Nothing happens when the group is back.
   */
  async forgetGroup(g: string, ids: readonly string[]): Promise<void> {
    const { store } = this;
    const isDone = await this.withBoth(async () => {
      if ((await store.group(g)) !== null) return false;
      const theirs = (await store.outbox()).filter((item) => item.g === g).map(({ id }) => id);
      for (const id of ids) if (theirs.includes(id)) await dropItem(store, id);
      return true;
    });
    if (!isDone) return;
    await this.settings.update(({ goneGroups }) => ({
      goneGroups: goneGroups.filter(({ id }) => id !== g),
    }));
  }

  /** Takes note that the person knows of the changes that were given up. */
  async dismissDiscarded(): Promise<void> {
    await this.withQueue(() => takeDiscarded(this.store));
    await this.look();
  }

  /**
   * Turns the notices of this phone on. Call it from a tap and wait for nothing before it, or the browser
   * does not ask the person. It rejects when the phone cannot store the choice.
   */
  async turnOnNotices(): Promise<NoticesAnswer> {
    if (this.shownPhase !== 'ready' || this.asking) throw new AppError('not_ready');
    return this.push.turnOn(this.config?.vapid.key ?? null);
  }

  /** Turns the notices of this phone off, for the server too as soon as it can be reached. */
  async turnOffNotices(): Promise<void> {
    if (this.shownPhase !== 'ready' || this.asking) throw new AppError('not_ready');
    await this.push.turnOff();
  }

  /** Says by the settings whether the person who is here gets notices on this phone. */
  hasNotices(settings: Pick<Settings, 'notices' | 'pushFor'>): boolean {
    return this.push.isOn(settings);
  }

  /** What the browser and the server say of the notices, for the diagnostics. */
  async pushState(): Promise<
    Awaited<ReturnType<PushNotices['state']>> & { server: SyncConfig['push'] | null }
  > {
    return { ...(await this.push.state()), server: this.config?.push ?? null };
  }

  /**
   * The only way in: a join, a sign-in, a sign-up, a recovery code or a passkey. Until its answer is stored
   * nobody types, and no tab asks the server who is here.
   *
   * After an answer that was lost, no round starts either, because the server may have ended the old
   * session: the screen offers the same request again, or calls `askWho` when the person leaves it.
   *
   * @param ask Sends the one request that can change who is here, and nothing that waits for a person.
   * @param givenUp The ids of the changes that the person gives up if it works. They are deleted before
   *   anything is sent; when that fails, `undropped` says so. After an answer that was lost they wait until
   *   the server says who is here.
   * @param isSignup Says that an account is made, whose recovery codes may be lost with the answer.
   */
  async enter<R extends Entry>(
    ask: () => Promise<R>,
    givenUp: readonly string[] = [],
    isSignup = false,
  ): Promise<R> {
    if (!['booting', 'signed_out', 'ready'].includes(this.shownPhase))
      throw new AppError('not_ready');
    // A sign-out that was begun comes before anybody new.
    if (this.pending && !(await this.finishSignOut()))
      return { ok: false, code: 'signing_out' } as R;
    const takeBack = isSignup ? null : await otherAsks(() => this.settings);
    const answer = await this.question.enter(ask, givenUp);
    if (!answer.ok && !LOST.includes(answer.code)) await takeBack?.();
    return answer;
  }

  /**
   * Finishes a sign-out that waits, if there is one, for a screen that has something to do before `enter`.
   * After true the settings and the sign-up can be read, unless the app is broken or its page has ended.
   * When nothing waits it asks nobody and takes no lock, so what follows a tap stays close to it.
   *
   * @returns Whether none waits any more.
   */
  async finishSignOut(): Promise<boolean> {
    // The page loads again once that is done, and must not cut off what follows the tap.
    const letGo =
      this.pending || this.shownPhase === 'booting' ? this.p.hold('session') : undefined;
    try {
      // The start may still be finding out whether there is one.
      await this.started;
      return await this.pendingOut.resume();
    } finally {
      letGo?.();
    }
  }

  /**
   * Signs the phone out and deletes all that the app keeps on it.
   *
   * @param known What the person was told would be lost: the last `ask`, or null when nobody asked yet.
   * @returns What would be lost, when that is more than the person knows of. Nothing was done then.
   */
  async signOut(
    known: Loss | null,
  ): Promise<{ ask: Loss } | { ended: 'online' | 'offline' | 'unfinished' }> {
    if (this.isOver() || this.pending || this.question.isUnderWay) throw new AppError('not_ready');
    const begun = await beginLeaving(
      known ?? { waiting: 0, blocked: 0 },
      () => this.countLoss(),
      () => this.stopFor('ending'),
      this.p.limit,
    ).catch((error: unknown) => {
      // Another tab signed the phone out while this one looked, and its page has ended by that.
      if (this.isOver()) return null;
      throw error;
    });
    if (begun === null) throw new AppError('signing_out');
    if ('ask' in begun) return begun;
    try {
      const ended = await leavePhone(this.exits());
      // Without a network there is nothing to load the start from.
      if (ended === 'online') this.p.home();
      else this.show('ended', ended);
      return { ended };
    } finally {
      begun.letGo();
    }
  }

  /** Counts what a sign-out would delete. */
  private async countLoss(): Promise<Loss> {
    const { review, items, meta } = await this.look();
    const all = unsentOf(review, items, meta.identity !== null, this.p.clock.now());
    return { waiting: all.waiting, blocked: all.blocked + all.kept + all.nobodys.count };
  }

  /** Asks the server who is here, because the person left the screen on which a request had no answer. */
  askWho(): void {
    this.question.leave();
  }

  /** Lets go of everything, as when the page is closed. */
  close(): void {
    this.isClosed = true;
    this.triggers.stop();
    this.question.close();
    this.pendingOut.rest();
    this.dropWait();
    for (const letGo of this.letGoOf.splice(0)) letGo();
    this.channel?.close();
    this.now.db.close();
  }

  /** The connection that is open now. */
  private get now(): ReturnType<App['connect']> {
    return this.opened as ReturnType<App['connect']>;
  }

  /** Makes a connection to the database, and what works on it. */
  private connect(): {
    db: PitchkinDb;
    store: DexieStore;
    settings: SettingsStore;
    signup: SignupStore;
    client: SyncClient;
  } {
    const { name, clock, rng, version, diag, reload, upgrade, pause } = this.p;
    const db = openDb({ name, reload, upgrade, deleted: () => this.gone() });
    const store = new DexieStore(db);
    const signup = new SignupStore(db);
    const client = new SyncClient({
      store: store as LocalStore,
      lock: webLock,
      transport: { send: (r) => this.send(r) },
      clock,
      rng,
      version,
      diag,
      signIns: () => this.signIns,
      welcomed: () => {
        yieldMarker();
        // A sign-up that waits holds a name, an address and the secret of an invite, and somebody else may be
        // here now. Nobody is kept waiting for it.
        void signup.clear().catch(() => undefined);
      },
      pause,
      givenUp: { ids: () => this.gaveUp.all, decide: (me) => this.hearGivenUp(me) },
    });
    return { db, store, settings: new SettingsStore(db), signup, client };
  }

  /** Sends a request, and takes note of what matters beyond the round that asked. */
  private async send(r: Parameters<Transport['send']>[0]): Promise<Reply> {
    const { signIns } = this;
    const tag = this.identity?.tag ?? null;
    const reply = await this.p.transport.send(r);
    if (signIns === this.signIns && reply.kind === 'ok' && r.path === '/api/sync')
      this.answers += 1;
    this.heed(reply, signIns, tag);
    return reply;
  }

  /**
   * Takes note when an answer says that the phone was signed out from elsewhere.
   *
   * @param signIns The count of sign-ins when the request left.
   * @param tag The device that was here then, as far as this page knew.
   */
  private heed(reply: Reply, signIns: number, tag: string | null): void {
    // An answer to a question from before the last sign-in is void, and says nothing of who is here now.
    if (signIns !== this.signIns) return;
    if (reply.kind === 'problem' && reply.status === 401 && reply.code === 'device_revoked') {
      this.isRevoked = true;
      this.revokedTag = tag;
      this.p.drop();
    }
  }

  /**
   * Empties the phone when a request that is no round was told of a sign-out from elsewhere. The cookie went
   * with that answer, so the next round would only hear that nobody is signed in, and leave everything here.
   */
  private endIfRevoked(): void {
    if (this.isRevoked) void this.revoke(this.held);
  }

  /** Goes from nothing to the first screen. */
  private async boot(): Promise<void> {
    // Two tabs that sync beside each other could send one person's changes under the name of another.
    if (!hasLocks()) {
      await this.breakDown('locks');
      return;
    }
    this.listen();
    try {
      if (await this.pendingOut.finish()) await this.open();
    } catch {
      await this.breakDown('storage');
    }
  }

  /** Ends an app that cannot start, and looks whether something is lost with it. */
  private async breakDown(why: 'storage' | 'locks'): Promise<void> {
    if (this.isOver()) return;
    this.stopFor('broken', why);
    this.strandedCount = await peekUnsent(this.p.name);
  }

  /** Opens the database, shows what is there, and starts the first round. */
  private async open(): Promise<void> {
    // A sign-out that had to be finished first has closed it.
    if (this.now.db.isOver) this.opened = this.connect();
    this.isUsing = true;
    await this.now.db.open();
    const first = await this.look();
    this.beganUnsure = first.meta.asked;
    await this.keepList(first, first);
    if (this.isOver()) return;
    // Dexie loses the transaction of a question that is not an async function itself.
    const subscription = liveQuery(async () => this.read()).subscribe({
      next: (look) => {
        this.take(look);
        this.follow();
      },
      error: () => undefined,
    });
    this.letGoOf.push(() => subscription.unsubscribe());
    if (first.meta.identity !== null) this.show('ready');
    else if (!this.p.isOnline()) this.showWho('offline');
    this.triggers.start();
    void this.tryFirst('open');
  }

  /** Asks for the first round since somebody came or since the start, and takes note of its end. */
  private async tryFirst(trigger: 'open' | 'change'): Promise<void> {
    const { roundSince, signIns } = this;
    this.isOthers = false;
    this.dropWait();
    try {
      // The round of whoever was here before may be at its end still, and is not the one that is asked for.
      if (roundSince !== null && roundSince !== signIns) await this.triggers.fire(trigger);
      await this.triggers.fire(trigger);
    } finally {
      // Whoever came meanwhile has a first round of their own.
      if (signIns === this.signIns) {
        // The next round of this tab says more. The other one may never end, as when the phone put it to sleep.
        if (!this.isOthers) this.hasTried = true;
        else if (!this.isClosed) this.dropWait = this.p.after(OTHERS, () => (this.hasTried = true));
      }
    }
  }

  /** Hears of the page and of the other tabs. */
  private listen(): void {
    this.letGoOf.push(
      watchPage((what) => this.hear(what)),
      // While a sign-out of its own waits for the server, the page shows nothing that would need a longer cover.
      watchReturn(
        () => this.hearWho(),
        () => hasMarker() && !this.pending,
      ),
      watchScreens(() => {
        const { signIns } = this;
        const tag = this.identity?.tag ?? null;
        return (reply) => {
          this.heed(reply, signIns, tag);
          this.endIfRevoked();
        };
      }),
    );
    this.channel = new BroadcastChannel(CHANNEL);
    this.channel.onmessage = ({ data }: MessageEvent<Told>) => {
      // A tab that has ended needs this too: it would empty the phone of whoever has come since.
      this.voidAll();
      if (data.t === 'who') void this.hearWho();
      else if (this.isUsing) this.hearWipe(data);
    };
  }

  /**
   * Takes note that another session begins, or that this one is over: an answer to what was asked before that
   * is void. What is under way is ended as well, because the browser obeys the headers of a void answer too.
   */
  private voidAll(): void {
    this.signIns += 1;
    this.p.drop();
  }

  /** Ends the page, or says better why it has ended: it may have seen before the word that all is going. */
  private hearWipe({ why, mark }: Extract<Told, { t: 'wipe' }>): void {
    this.toldMark = mark;
    const isBetter = !this.isTold && ['emptied', 'other_tab'].includes(this.shownReason ?? '');
    this.isTold = true;
    if (this.shownPhase === 'ended' && isBetter) this.show('ended', why);
    this.gone(why);
  }

  /** What a sign-out needs of this app. */
  private exits(): ExitPorts {
    return {
      name: this.p.name,
      transport: this.p.transport,
      drop: this.p.drop,
      channel: this.channel,
      close: () => this.now.db.close(),
      ended: () => this.voidAll(),
      limit: this.p.limit,
    };
  }

  /**
   * Loads the page again after a sign-out that waited, as soon as nobody would lose what they type. Only a page
   * that loads brings the service worker back, without which the next person has no app when there is no
   * network, and no notices. Until then its files are gone, so it waits for the network.
   */
  private async loadAnew(): Promise<void> {
    await this.p.upgrade();
    // What an app that has ended says would go with it.
    if (this.isOver()) return;
    if (this.p.isOnline()) this.p.reload();
    else this.isLoadDue = true;
  }

  /** Does what an event of the page asks for. */
  private hear(what: PageEvent): void {
    this.isOnline = this.p.isOnline();
    if (this.isLoadDue && this.isOnline) {
      this.isLoadDue = false;
      void this.loadAnew();
    }
    if (this.pending) {
      if (!this.p.isVisible()) this.pendingOut.rest();
      else if (what !== 'offline') void this.pendingOut.resume();
      return;
    }
    if (what === 'online' || what === 'push') void this.triggers.fire(what);
    else if (what === 'seen' && this.p.isVisible()) void this.triggers.fire('visible');
    else if (what === 'seen') this.triggers.hidden();
  }

  /** Takes note that somebody came or went in another tab, or may have while this page was put away. */
  private async hearWho(): Promise<void> {
    if (this.isOver()) return;
    if (this.pending) {
      await this.pendingOut.resume();
      return;
    }
    // Another tab has begun to sign the phone out, and may not have been able to delete what this one holds.
    if (await isCertain(this.p.limit)) this.gone();
    if (this.isOver()) return;
    // The tab with the sign-in may be closed before it has looked at the notices of the phone.
    this.push.isDue = true;
    this.isSignedOut = false;
    this.isSettled = false;
    this.hasTried = false;
    // The word may be late: what a request of this tab has given up since stands in the place of the older.
    if (!this.question.hasNoted) this.gaveUp.yield();
    await this.look().catch(() => undefined);
    this.question.endByOther();
    this.follow();
    // Where nobody was, no clock runs that would ask for the first round. Whether that is so cannot be told
    // here: the store may have said who came before this word did.
    void this.tryFirst('change');
  }

  /** Reads all that the app shows of itself, in one transaction. */
  private read(): Promise<Look> {
    this.looks += 1;
    const n = this.looks;
    return readLook(this.store, n);
  }

  /** Shows what was read, unless something newer is shown. */
  private take(look: Look): void {
    const { seen } = this;
    // A page that has ended shows nothing of the person any more.
    if (this.isOver() || look.n <= (seen?.n ?? 0)) return;
    // Nobody and nothing where there was somebody is not the end of a session, which keeps what waits.
    this.isEmptied =
      look.meta.identity === null &&
      look.items.length === 0 &&
      (this.isEmptied || (seen?.meta.identity ?? null) !== null);
    if (this.undroppedCount > 0) {
      // Another tab may have managed to delete them.
      const ids = [...this.gaveUp.ids, ...this.gaveUp.held];
      this.undroppedCount = look.items.filter(({ id }) => ids.includes(id)).length;
    }
    if (!this.isEmptied) this.held = look.items.length;
    this.question.note(look.meta.asked);
    this.seen = look;
  }

  /** Reads the store and shows it. */
  private async look(): Promise<Look> {
    const look = await this.read();
    this.take(look);
    return look;
  }

  /** Follows what this tab or another one has stored about who is here. */
  private follow(): void {
    // Whichever tab got a good answer stored that nothing is asked any more.
    if (this.seen?.meta.asked === false) this.question.endByOther();
    if (this.asking || this.isOver()) return;
    if (this.identity !== null) {
      // Also before the round has ended that found it out. Its first answer brings the names of all groups, and
      // then it loads one after the other, each for as long as the network takes.
      if (this.shownPhase !== 'ready') this.show('ready');
    } else if (this.working === 0 && this.shownPhase === 'ready')
      this.show('signed_out', 'expired');
  }

  /** Says that this page is over: nothing here asks or stores anything any more. */
  private isOver(): boolean {
    return this.isClosed || ['ending', 'ended', 'broken'].includes(this.shownPhase);
  }

  /** Shows other screens. */
  private show(phase: Phase, reason: Reason = null): void {
    // The screen that somebody was asked about goes with the phase; before the first one there was none.
    if (this.shownPhase !== 'booting' && phase !== this.shownPhase) leave.stay();
    this.shownPhase = phase;
    this.shownReason = reason;
  }

  /** Shows the screens for who is here, after a round that ended so. */
  private showWho(status: SyncOutcome['status'] | null): void {
    if (this.identity !== null) this.show('ready');
    else {
      const isExpired =
        this.shownPhase === 'ready' ||
        this.shownReason === 'expired' ||
        (this.seen?.items.length ?? 0) > 0;
      const isUnsure =
        this.shownReason === 'unsure' || (this.beganUnsure && status === 'signed_out');
      const other = isUnsure ? 'unsure' : status === 'offline' ? 'offline' : null;
      this.show('signed_out', isExpired ? 'expired' : other);
    }
  }

  /** Does something that may change who is here or what is on the phone, and lets the store wait for it. */
  private async work<T>(fn: (before: Look) => Promise<T>): Promise<T> {
    this.working += 1;
    try {
      return await fn(await this.look());
    } finally {
      this.working -= 1;
      this.follow();
    }
  }

  /** Takes note of an error of the store, when it says that the phone has no room left. */
  private noteFull(error: unknown): void {
    if (isFullError(error)) this.isFull = true;
  }

  /** Runs what the client does; null when the store took no more. */
  private async tryTo<T>(fn: () => Promise<T>): Promise<T | null> {
    try {
      const answer = await fn();
      this.isFull = false;
      return answer;
    } catch (error) {
      if (!this.isOver()) {
        this.noteFull(error);
        log('round_failed');
      }
      return null;
    }
  }

  /** Deletes what the person gave up, if there is something; false when the store did not take that. */
  private async dropGivenUp(): Promise<boolean> {
    const { length } = this.gaveUp.ids;
    if (length > 0)
      try {
        await this.withQueue(() => this.gaveUp.drop(this.store));
      } catch {
        this.undroppedCount = length;
        return false;
      }
    this.undroppedCount = this.gaveUp.held.length;
    return true;
  }

  /** Lets go of what was given up, or not, by what the server says of who is here. */
  private async hearGivenUp(me: Identity | null): Promise<void> {
    await this.gaveUp.hear(this.store, me);
    // The round ends here, so nothing is sent beside them.
    if (!(await this.dropGivenUp())) throw new AppError('busy');
  }

  /** Makes one round, unless a tab asks who is here. */
  private async round(): Promise<Ended> {
    this.roundSince = this.signIns;
    try {
      return await this.oneRound(this.signIns);
    } finally {
      this.roundSince = null;
    }
  }

  /** Does the work of a round that began after so many sign-ins. */
  private async oneRound(signIns: number): Promise<Ended> {
    if (this.isOver()) return 'done';
    // Another tab has begun to sign the phone out.
    if (await isCertain(this.p.limit)) this.gone();
    if (this.isOver()) return 'done';
    if (await this.question.isOpen()) {
      if (this.shownPhase === 'booting') this.showWho(null);
      return 'busy';
    }
    if (!(await this.dropGivenUp())) {
      if (this.shownPhase === 'booting') this.showWho(null);
      throw new AppError('busy');
    }
    return this.work(async (before) => {
      const { answers } = this;
      const { choices } = this.push;
      const outcome = await this.tryTo(() => this.now.client.sync());
      if (this.answers > answers) this.isSettled = true;
      if (outcome !== null && !this.isOver()) this.lastOutcome = outcome;
      await this.settle(before, outcome?.status ?? null, outcome);
      // Only an answer from after the last sign-in says what the server knows of this session.
      if (this.answers > answers) {
        void this.settlePush(choices);
        // What the round brought is stored and shown by now.
        this.heardCount += 1;
      }
      const isBusy = outcome?.status === 'busy';
      // Of whoever came since, it says nothing.
      if (signIns === this.signIns) {
        this.isOthers = isBusy;
        if (!isBusy) this.hasTried = true;
      }
      if (outcome === null) throw new AppError('busy');
      if (isBusy) return 'busy';
      if (this.answers > answers || !UNANSWERED.has(outcome.status)) return 'done';
      return outcome.status === 'offline' ? 'silent' : 'failed';
    });
  }

  /** Does what an answer of the server asks for, whatever the question was. */
  private async settle(
    before: Look,
    status: SyncOutcome['status'] | null,
    outcome: SyncOutcome | null = null,
  ): Promise<void> {
    // Only a round that emptied the store itself has counted what went. One that found it closed or emptied by
    // the browser has not, nor does it know what was typed since it began.
    if (this.isRevoked)
      await this.revoke(outcome?.status === 'device_revoked' ? outcome.discarded : this.held);
    if (this.isOver()) return;
    if (status === 'signed_out') {
      this.isSignedOut = true;
      void dropReceipts().catch(() => log('receipts_failed'));
    }
    // A single request can learn this as well as a round.
    if ((status === 'maintenance' || status === 'refresh') && this.lastOutcome?.status !== status)
      this.lastOutcome = { status, discarded: 0, newOps: 0, gone: [] };
    try {
      const now = await this.look();
      await this.keepList(before, now, outcome?.gone);
      await this.keepPush(before, now);
      await this.claim(before, now);
    } catch {
      // The store is gone or full, and what it held last is shown on.
    }
    if (this.isOver()) return;
    if (status === 'refresh') void this.p.forceUpdate().catch(() => log('update_failed'));
    // Another tab is at it, and will know who is here.
    if (status !== 'busy' || this.shownPhase !== 'booting') this.showWho(status);
  }

  /** Notes whose recovery codes were lost when the answer to a sign-up was, but not the session. */
  private async claim(before: Look, after: Look): Promise<void> {
    // Nobody has said yet who is here.
    if (after.meta.asked) return;
    const accountOf = ({ meta }: Look): string | null => meta.identity?.account ?? null;
    const who = { had: accountOf(before), has: accountOf(after) };
    if (await claimCodes(() => this.settings, who)) this.claimed += 1;
  }

  /** Remembers the groups that left the phone, for whoever is here. */
  private keepList(before: Look, after: Look, gone: SyncOutcome['gone'] = []): Promise<void> {
    return keepGone(this.settings, before, after, gone, this.p.clock.now());
  }

  /** Lets a guest who signed in on this phone keep the notices: to the server it is the same device. */
  private async keepPush(before: Look, after: Look): Promise<void> {
    const [was, is] = [before.meta.identity, after.meta.identity];
    if (is === null || isSame(was, is)) return;
    this.push.isDue = true;
    if (was === null || was.account !== null || was.tag !== is.tag) return;
    await this.settings.update(({ pushFor }) =>
      pushFor === pushOwner(was) ? { pushFor: pushOwner(is) } : {},
    );
  }

  /**
   * Keeps the push subscription right, once after a start and once after everybody who came. What could not
   * be done is done again after the next round that is answered.
   *
   * @param choices How often the person had chosen when the round began.
   */
  private async settlePush(choices: number): Promise<void> {
    const { config } = this;
    if (!this.push.isDue || this.shownPhase !== 'ready' || config === null) return;
    this.push.isDue = false;
    try {
      if (!(await this.push.settle(config, choices))) this.push.isDue = true;
    } catch {
      // The next start tries again.
      if (!this.isOver()) log('push_failed');
    }
  }

  /** Shows the app to whoever came. */
  private async welcome(before: Look): Promise<void> {
    this.isSignedOut = false;
    this.isSettled = false;
    this.hasTried = false;
    await this.dropGivenUp();
    const now = await this.look();
    await this.keepList(before, now).catch(() => undefined);
    await this.keepPush(before, now).catch(() => undefined);
    // Also for somebody who came back: a lost cookie makes a new device, which the server never writes to.
    this.push.isDue = true;
    this.channel?.postMessage({ t: 'who' } satisfies Told);
    this.showWho(null);
  }

  /** Lets rounds start again, and one at once when it matters who is here. */
  private goOn(isNews: boolean): void {
    if (this.isOver()) return;
    this.triggers.start();
    // Not as `open`, which a round that is just ending would seem to answer.
    if (isNews) void this.tryFirst('change');
  }

  /** Changes the queue as the only one who does. */
  private async withQueue<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const answer = (await webLock.run(OUTBOX_LOCK, fn)) as T;
      this.isFull = false;
      return answer;
    } catch (error) {
      if (!(error instanceof AppError || error instanceof QueueError) && !this.isOver()) {
        this.noteFull(error);
        log('save_failed');
      }
      throw error;
    }
  }

  /** Takes something out of the queue while no request with it is on its way. */
  private async withBoth<T>(fn: () => Promise<T>): Promise<T> {
    const answer = (await webLock.run(SYNC_LOCK, () => this.withQueue(fn))) as T;
    const now = await this.look();
    await this.keepList(now, now).catch(() => undefined);
    return answer;
  }

  /** Lets nothing start any more, and shows why. */
  private stopFor(phase: Phase, reason: Reason = null): void {
    this.triggers.stop();
    this.question.close();
    this.show(phase, reason);
    this.seen = null;
    opened.clear();
  }

  /** Ends this page, because the phone was signed out, or its database is gone. */
  private gone(why: WhyWiped | 'emptied' = hasMarker() ? 'other_tab' : 'emptied'): void {
    if (this.isOver()) return;
    this.lostCount = this.held;
    sessionStorage.clear();
    // When the server signed the phone out, the round that heard it does the rest.
    if (this.isRevoked) this.stopFor('ending');
    else this.stopFor('ended', why);
    this.now.db.close();
  }

  /** Ends this page, and empties the phone, because it was signed out from elsewhere. */
  private async revoke(lost: number): Promise<void> {
    if (this.isRevoking || this.isClosed) return;
    this.isRevoking = true;
    this.stopFor('ending');
    this.now.db.close();
    await emptyPhone({ ...this.exits(), told: () => this.toldMark }, this.revokedTag);
    this.lostCount = lost;
    this.show('ended', 'revoked');
  }
}

/** A queue with nothing in it. */
const NOTHING: ReviewList = {
  mine: [],
  nobodys: { count: 0, oldest: null, ids: [] },
  signedOut: { count: 0, oldest: null },
};

/** The problems of a single request that mean the same as the outcomes of a round of that name. */
function statusOf(problem: string | null): SyncOutcome['status'] | null {
  switch (problem) {
    case 'signed_out':
    case 'device_revoked':
    case 'refresh':
    case 'maintenance':
      return problem;
    default:
      return null;
  }
}

let app: App | undefined;
/** The app of this page. */
export function theApp(): App {
  app ??= new App();
  return app;
}
