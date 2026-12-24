import type {
  AccountSet,
  Clock,
  JoinReply,
  PhoneOp,
  Rng,
  SessionReply,
  SyncConfig,
} from '@pitchkin/engine';
import { liveQuery } from 'dexie';
import { DB_NAME, openDb, type PitchkinDb } from '../db/schema';
import { peekUnsent } from '../db/peek';
import { SettingsStore } from '../db/settings';
import { isFullError } from '../db/errors';
import { DexieStore } from '../db/store';
import { systemClock } from '../ports/clock';
import { log } from '../ports/logger';
import { systemRng } from '../ports/rng';
import {
  enqueue,
  httpTransport,
  OUTBOX_LOCK,
  QueueError,
  retry,
  SYNC_LOCK,
  SyncClient,
  takeDiscarded,
  type Identity,
  type LocalStore,
  type ReviewList,
  type SyncOutcome,
  type Transport,
  type Trigger,
} from '../sync';
import { answerOf, type ChangeAnswer } from './change';
import { CHANNEL, type Told, type WhyWiped } from './channel';
import { cspDiag } from './diag';
import { GaveUp } from './gave-up';
import {
  beginLeaving,
  finishLeaving,
  isCertain,
  isLeaving,
  leavePhone,
  type ExitPorts,
  type Loss,
} from './exits';
import { opened } from './links';
import { hasLocks, isHeld, lockWithin, realLimit, webLock, type Limit } from './lock';
import { keepGone, readLook, type Look } from './look';
import { goHome, isPageSeen, reloadPage, watchPage, type PageEvent } from './page';
import { Triggers, type Ended } from './triggers';
import { dropItem, dropNobodys, unsentOf, type Taken, type Unsent } from './unsent';

import { dropReceipts, hasMarker, setMarker, wipePhone } from './wipe';

export type { ChangeAnswer };

/** Where the app is: which screens there are to show. */
export type Phase = 'booting' | 'signed_out' | 'ready' | 'ending' | 'ended' | 'broken';
/**
 * Why nobody is signed in, or why the page has ended: the phone was signed out from elsewhere or in another
 * tab, the browser emptied its storage, or a sign-out is made that the server does not know of yet. After
 * `unfinished` the phone does not remember that, so the person has to open the app with a network once more.
 * While a sign-out is `pending` it says what that waits for: `offline`, or an `other_tab` that holds
 * something of the app. An app that is `broken` cannot use the `storage`, or the browser has no `locks`.
 */
type Reason =
  'expired' | WhyWiped | 'emptied' | 'offline' | 'unfinished' | 'storage' | 'locks' | null;

/** What a request that can change who is here came back with. */
type Entry = { ok: true; body: JoinReply | SessionReply } | { ok: false; code: string };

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
};

/** Thrown when the app cannot take a change; the message is a code, never what was typed. */
export class AppError extends Error {
  /** Creates the error. */
  constructor(code: 'not_ready' | 'guest' | 'identity' | 'busy' | 'signing_out') {
    super(code);
    this.name = 'AppError';
  }
}

/**
 * The lock of a tab that asked for something that can change who is here and has no answer to go by. No
 * other tab starts a round for a while then: the old session may be over, and a round would empty the phone.
 */
const ASKING = 'pitchkin-asking';
/** How long the server keeps the old session's place for an answer that was lost. */
const PLACE = 600_000;
/**
 * How long another tab waits for the answer to that question. The tab that asked may sleep for days, and
 * what is typed here must not wait for it.
 */
const HEED = 120_000;
/** How often a sign-out that the server does not know of yet is tried again. */
const AGAIN = 60_000;
/** How long a request may take, because a round lets nobody else start one until it has ended. */
const PATIENCE = 30_000;
/** After these answers nobody can say whether the request did its work. */
const LOST: readonly string[] = ['offline', 'blocked', 'internal', 'unknown', 'quota_exhausted'];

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
    transport: httpTransport(
      (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(PATIENCE) }),
      '',
    ),
    diag: cspDiag((window.__pkCsp as Record<string, number> | undefined) ?? {}),
    isOnline: () => navigator.onLine,
    isVisible: isPageSeen,
    reload: reloadPage,
    home: goHome,
    upgrade: () => Promise.resolve(),
    forceUpdate: () => Promise.resolve(),
    hold: () => () => undefined,
  };
}

/** The running app: it opens the database, keeps the phone and the server the same, and knows who is here. */
export class App {
  private readonly p: AppPorts;
  private readonly triggers: Triggers;
  private channel: BroadcastChannel | null = null;
  private readonly letGoOf: (() => void)[] = [];

  private shownPhase = $state<Phase>('booting');
  private shownReason = $state<Reason>(null);
  private isOnline = $state(true);
  private lastOutcome = $state.raw<SyncOutcome | null>(null);
  private isFull = $state(false);
  private isPending = $state(false);
  private lostCount = $state(0);
  private strandedCount = $state<number | null>(null);
  private readonly gaveUp = new GaveUp();
  private undroppedCount = $state(0);
  /** Says that a request that can change who is here is on its way, or that its answer was lost. */
  private isAsking = $state(false);
  /** Says that the server has answered since somebody came, so what is nobody's by now stays so. */
  private isSettled = $state(false);
  private seen = $state.raw<Look | null>(null);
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
  /** Says that the server has said that nobody is signed in. */
  private isSignedOut = false;
  /** Counts the syncs that got an answer. */
  private answers = 0;
  /** Says that the server signed this phone out for good. */
  private isRevoked = false;
  private isRevoking = false;
  /** Says that this tab has begun to use the database, so that a wipe is for it too. */
  private isUsing = false;
  private resuming: Promise<boolean> | null = null;
  /** Takes the timer back that tries again to finish a sign-out; there is one at most. */
  private dropAgain = (): void => undefined;
  private isUpdating = false;
  private isClosed = false;
  /** Ends the question of who is here for the other tabs. */
  private endQuestion: (() => void) | null = null;
  /** Takes the end back that a question has by itself. */
  private keepQuestion: (() => void) | null = null;
  private isEntering = false;
  /** Since when another tab has had a question open, as far as this one saw. */
  private heedsSince: number | null = null;
  /** Says that the person left the screen that asks while the answer was on its way. */
  private hasLeft = false;

  private readonly counted = $derived.by((): Unsent => {
    const { seen } = this;
    const isIn = seen !== null && seen.meta.identity !== null;
    const { review = NOTHING, items = [] } = seen ?? {};
    const all = unsentOf(review, items, isIn, this.p.clock.now());
    // Until the server has answered, some of it may still turn out to be theirs.
    const isEarly = this.shownPhase === 'ready' && !this.isSettled;
    return isEarly ? { ...all, nobodys: { count: 0, oldest: null } } : all;
  });

  /** Creates the app; it does nothing before `start`. */
  constructor(ports: Partial<AppPorts> = {}) {
    this.p = { ...realPorts(), ...ports };
    const { clock, after, isVisible } = this.p;
    this.isOnline = this.p.isOnline();
    this.opened = this.connect();
    this.triggers = new Triggers({
      clock,
      after,
      isVisible,
      isOnline: () => this.p.isOnline(),
      meta: () => this.store.meta(),
      round: () => this.round(),
      who: () => (this.identity !== null ? 'here' : this.isSignedOut ? 'nobody' : 'unknown'),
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
    return this.isPending;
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
   * How many changes that the person gave up could not be deleted yet. Nothing is sent until they are, so
   * that none of them goes out after all.
   */
  get undropped(): number {
    return this.undroppedCount;
  }
  /** Says that nobody can type now, because a question about who is here is open. */
  get asking(): boolean {
    return this.isAsking;
  }
  /** The phone's copy. */
  get store(): DexieStore {
    return this.now.store;
  }
  /** The settings of the app on this phone. */
  get settings(): SettingsStore {
    return this.now.settings;
  }

  /** Opens the database, shows what is there, and starts the first round. */
  start(): Promise<void> {
    this.started ??= this.boot();
    return this.started;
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
    if (this.shownPhase !== 'ready' || this.isAsking) throw new AppError('not_ready');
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
    if (this.shownPhase !== 'ready' || (await this.isOpenQuestion()))
      return { ok: false, why: 'later' };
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

  /** Brings older changes of a group; `more` says whether there are still older ones. */
  async history(g: string): Promise<{ more: boolean } | { problem: string }> {
    if (this.shownPhase !== 'ready' || (await this.isOpenQuestion())) return { problem: 'busy' };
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

  /** Takes note that the person knows of the changes that were given up. */
  async dismissDiscarded(): Promise<void> {
    await this.withQueue(() => takeDiscarded(this.store));
    await this.look();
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
   *   anything is sent; when that fails, `undropped` says so.
   */
  async enter<R extends Entry>(ask: () => Promise<R>, givenUp: readonly string[] = []): Promise<R> {
    if (!['booting', 'signed_out', 'ready'].includes(this.shownPhase))
      throw new AppError('not_ready');
    // A sign-out that was begun comes before anybody new.
    if (this.isPending && !(await this.resume())) return { ok: false, code: 'signing_out' } as R;
    if (this.isEntering) throw new AppError('busy');
    this.isEntering = true;
    this.isAsking = true;
    this.hasLeft = false;
    this.keepQuestion?.();
    this.triggers.stop();
    const letGo = this.p.hold('session');
    let hasEntered = false;
    try {
      this.endQuestion ??=
        (await lockWithin(ASKING, 1_000, this.p.limit)) ?? ((): void => undefined);
      return await this.work(async (before) => {
        const answer = await this.ask(ask, givenUp);
        if (answer.ok) {
          hasEntered = true;
          await this.welcome(before);
        }
        const isOpen = !answer.ok && (await this.look()).meta.asked;
        if (!isOpen || this.hasLeft) this.closeQuestion();
        else this.keepQuestion = this.p.after(PLACE, () => this.askWho());
        return answer;
      });
    } catch (error) {
      this.closeQuestion();
      throw error;
    } finally {
      letGo();
      this.isEntering = false;
      if (!this.isAsking) this.goOn(hasEntered || this.hasLeft);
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
    if (this.isOver() || this.isPending || this.isEntering) throw new AppError('not_ready');
    const begun = await beginLeaving(
      known ?? { waiting: 0, blocked: 0 },
      () => this.countLoss(),
      () => this.stopFor('ending'),
      this.p.limit,
    );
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
    this.hasLeft = true;
    if (!this.isAsking || this.isEntering) return;
    this.closeQuestion();
    this.isSignedOut = false;
    this.goOn(true);
  }

  /** Lets go of everything, as when the page is closed. */
  close(): void {
    this.isClosed = true;
    this.triggers.stop();
    this.closeQuestion();
    this.dropAgain();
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
    client: SyncClient;
  } {
    const { name, clock, rng, version, diag, reload, upgrade, pause } = this.p;
    const db = openDb({ name, reload, upgrade, deleted: () => this.gone() });
    const store = new DexieStore(db);
    const client = new SyncClient({
      store: store as LocalStore,
      lock: webLock,
      transport: { send: (r) => this.send(r) },
      clock,
      rng,
      version,
      diag,
      signIns: () => this.signIns,
      pause,
    });
    return { db, store, settings: new SettingsStore(db), client };
  }

  /** Sends a request, and takes note of what matters beyond the round that asked. */
  private async send(r: {
    method: string;
    path: string;
    body?: unknown;
  }): Promise<Awaited<ReturnType<Transport['send']>>> {
    const { signIns } = this;
    const reply = await this.p.transport.send(r);
    // An answer to a question from before the last sign-in is void, and says nothing of who is here now.
    if (signIns !== this.signIns) return reply;
    if (reply.kind === 'ok' && r.path === '/api/sync') this.answers += 1;
    if (reply.kind === 'problem' && reply.status === 401 && reply.code === 'device_revoked')
      this.isRevoked = true;
    return reply;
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
      if (await this.finish()) await this.open();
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

  /** Finishes a sign-out that was begun, if there is one; false when that has to wait. */
  private async finish(): Promise<boolean> {
    const end = await finishLeaving(this.exits());
    if (end === 'none' || end === 'done') return true;
    if (this.isOver()) return false;
    // Nothing may be stored on a phone that is about to be emptied.
    this.now.db.close();
    this.isPending = true;
    this.show('signed_out', end);
    this.dropAgain();
    // Whoever looks again starts it anew.
    if (this.p.isVisible()) this.dropAgain = this.p.after(AGAIN, () => void this.resume());
    return false;
  }

  /** Tries again to finish a sign-out, and starts the app anew when it is finished. */
  private resume(): Promise<boolean> {
    this.resuming ??= (async () => {
      if (!this.isPending) return true;
      if (this.isOver() || !(await this.finish())) return false;
      this.show('signed_out');
      this.opened = this.connect();
      await this.open();
      this.isPending = false;
      return true;
    })()
      .catch(async () => {
        await this.breakDown('storage');
        return false;
      })
      .finally(() => (this.resuming = null));
    return this.resuming;
  }

  /** Opens the database, shows what is there, and starts the first round. */
  private async open(): Promise<void> {
    this.isUsing = true;
    await this.now.db.open();
    const first = await this.look();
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
    void this.triggers.fire('open');
  }

  /** Hears of the page and of the other tabs. */
  private listen(): void {
    this.letGoOf.push(watchPage((what) => this.hear(what)));
    this.channel = new BroadcastChannel(CHANNEL);
    this.channel.onmessage = ({ data }: MessageEvent<Told>) => {
      if (data.t === 'who') void this.hearWho();
      else if (this.isUsing) this.hearWipe(data.why);
    };
  }

  /** Ends the page, or says better why it has ended: the database may be gone before the word comes. */
  private hearWipe(why: WhyWiped): void {
    if (this.shownPhase === 'ended' && this.shownReason === 'emptied') this.show('ended', why);
    this.gone(why);
  }

  /** What a sign-out needs of this app. */
  private exits(): ExitPorts {
    return {
      name: this.p.name,
      transport: this.p.transport,
      channel: this.channel,
      close: () => this.now.db.close(),
      ended: () => (this.signIns += 1),
      limit: this.p.limit,
    };
  }

  /** Does what an event of the page asks for. */
  private hear(what: PageEvent): void {
    this.isOnline = this.p.isOnline();
    if (this.isPending) {
      if (!this.p.isVisible()) this.dropAgain();
      else if (what !== 'offline') void this.resume();
      return;
    }
    if (what === 'online' || what === 'push') void this.triggers.fire(what);
    else if (what === 'seen' && this.p.isVisible()) void this.triggers.fire('visible');
    else if (what === 'seen') this.triggers.hidden();
  }

  /** Takes note that somebody came or went in another tab. */
  private async hearWho(): Promise<void> {
    if (this.isOver()) return;
    if (this.isPending) {
      await this.resume();
      return;
    }
    // An answer to what was asked before that is void.
    this.signIns += 1;
    this.isSignedOut = false;
    this.isSettled = false;
    await this.look().catch(() => undefined);
    this.endOwnQuestion();
    this.follow();
  }

  /** Ends the question of this tab because another one had an answer, unless a request is on its way. */
  private endOwnQuestion(): void {
    if (!this.isAsking || this.isEntering) return;
    this.closeQuestion();
    this.goOn(true);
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
      const { ids } = this.gaveUp;
      this.undroppedCount = look.items.filter(({ id }) => ids.includes(id)).length;
    }
    if (!this.isEmptied) this.held = look.items.length;
    this.heedsSince = look.meta.asked ? (this.heedsSince ?? this.p.clock.now()) : null;
    this.seen = look;
  }

  /** Reads the store and shows it. */
  private async look(): Promise<Look> {
    const look = await this.read();
    this.take(look);
    return look;
  }

  /** Follows what another tab found out about who is here. */
  private follow(): void {
    // Whichever tab got a good answer stored that nothing is asked any more.
    if (this.seen?.meta.asked === false) this.endOwnQuestion();
    if (this.working > 0 || this.isAsking || this.isOver()) return;
    if (this.identity !== null && this.shownPhase !== 'ready') this.show('ready');
    else if (this.identity === null && this.shownPhase === 'ready')
      this.show('signed_out', 'expired');
  }

  /** Says that this page is over: nothing here asks or stores anything any more. */
  private isOver(): boolean {
    return this.isClosed || ['ending', 'ended', 'broken'].includes(this.shownPhase);
  }

  /** Shows other screens. */
  private show(phase: Phase, reason: Reason = null): void {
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
      this.show('signed_out', isExpired ? 'expired' : status === 'offline' ? 'offline' : null);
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
    this.undroppedCount = 0;
    return true;
  }

  /** Says whether this tab asks who is here, or another one does and nobody has had an answer yet. */
  private async isOpenQuestion(): Promise<boolean> {
    if (this.isAsking) return true;
    if (!(await isHeld(ASKING)) || !(await this.store.meta()).asked) {
      this.heedsSince = null;
      return false;
    }
    const now = this.p.clock.now();
    this.heedsSince ??= now;
    // A clock that was set back since says nothing.
    return now >= this.heedsSince && now - this.heedsSince < HEED;
  }

  /** Makes one round, unless a tab asks who is here. */
  private async round(): Promise<Ended> {
    if (this.isOver()) return 'done';
    // Another tab has begun to sign the phone out.
    if (await isCertain(this.p.limit)) this.gone();
    if (this.isOver()) return 'done';
    if (await this.isOpenQuestion()) {
      if (this.shownPhase === 'booting') this.showWho(null);
      return 'busy';
    }
    if (!(await this.dropGivenUp())) {
      if (this.shownPhase === 'booting') this.showWho(null);
      throw new AppError('busy');
    }
    return this.work(async (before) => {
      const { answers } = this;
      const outcome = await this.tryTo(() => this.now.client.sync());
      if (this.answers > answers) this.isSettled = true;
      if (outcome !== null && !this.isOver()) this.lastOutcome = outcome;
      await this.settle(before, outcome?.status ?? null, outcome ?? undefined);
      if (outcome === null) throw new AppError('busy');
      return outcome.status === 'busy' ? 'busy' : 'done';
    });
  }

  /** Does what an answer of the server asks for, whatever the question was. */
  private async settle(
    before: Look,
    status: SyncOutcome['status'] | null,
    { gone, discarded }: Pick<SyncOutcome, 'gone' | 'discarded'> = {
      gone: [],
      discarded: before.items.length,
    },
  ): Promise<void> {
    if (this.isRevoked) await this.revoke(discarded);
    if (this.isOver()) return;
    if (status === 'signed_out') {
      this.isSignedOut = true;
      void dropReceipts().catch(() => log('receipts_failed'));
    }
    if (status === 'maintenance' && this.lastOutcome?.status !== status)
      this.lastOutcome = { status, discarded: 0, newOps: 0, gone: [] };
    try {
      const now = await this.look();
      await this.keepList(before, now, gone);
    } catch {
      // The store is gone or full, and what it held last is shown on.
    }
    if (this.isOver()) return;
    if (status === 'refresh' && !this.isUpdating) {
      this.isUpdating = true;
      void this.p.forceUpdate().catch(() => log('update_failed'));
    }
    // Another tab is at it, and will know who is here.
    if (status !== 'busy' || this.shownPhase !== 'booting') this.showWho(status);
  }

  /** Remembers the groups that left the phone, for whoever is here. */
  private keepList(before: Look, after: Look, gone: SyncOutcome['gone'] = []): Promise<void> {
    return keepGone(this.settings, before, after, gone, this.p.clock.now());
  }

  /** Sends what can change who is here, and has it stored who is. */
  private async ask<R extends Entry>(
    ask: () => Promise<R>,
    givenUp: readonly string[],
  ): Promise<R> {
    const held: { answer?: R } = {};
    let hasFailed = false;
    try {
      await this.now.client.changeWho(async () => {
        const answer = await ask().catch((error: unknown) => {
          hasFailed = true;
          throw error;
        });
        held.answer = answer;
        if (answer.ok) {
          this.signIns += 1;
          // Before it is stored who is here: from then on another tab could send them.
          this.gaveUp.add(givenUp);
          return answer.body;
        }
        return LOST.includes(answer.code) ? undefined : 'refused';
      });
    } catch (error) {
      if (!hasFailed && !this.isOver()) this.noteFull(error);
      throw error;
    }
    return held.answer as R;
  }

  /** Shows the app to whoever came. */
  private async welcome(before: Look): Promise<void> {
    this.isSignedOut = false;
    this.isSettled = false;
    await this.dropGivenUp();
    await this.keepList(before, await this.look()).catch(() => undefined);
    this.channel?.postMessage({ t: 'who' } satisfies Told);
    this.showWho(null);
  }

  /** Ends the question of who is here: people may type, and rounds may start. */
  private closeQuestion(): void {
    this.endQuestion?.();
    this.endQuestion = null;
    this.keepQuestion?.();
    this.keepQuestion = null;
    this.isAsking = false;
  }

  /** Lets rounds start again, and one at once when it matters who is here. */
  private goOn(isNews: boolean): void {
    if (this.isOver()) return;
    this.triggers.start();
    // Not as `open`, which a round that is just ending would seem to answer.
    if (isNews) void this.triggers.fire('change');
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
    this.closeQuestion();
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

  /** Empties a phone that was signed out from elsewhere. The session is over, so nobody is told. */
  private async revoke(lost: number): Promise<void> {
    if (this.isRevoking || this.isClosed) return;
    this.isRevoking = true;
    this.stopFor('ending');
    this.now.db.close();
    const left = await wipePhone(this.p.name, {
      own: this.channel,
      why: 'revoked',
      limit: this.p.limit,
    });
    // The next start tries again to delete what is left.
    if (left.length > 0) setMarker();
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
