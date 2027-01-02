// How a new version reaches a phone that has the app open. The browser fetches the new service worker by
// itself; it then waits until this page says that it may take over, and the page loads again from the new
// files. That must never cost a person what they type or are shown only once, and it must never stay undone
// for good either: a phone that the server refuses to talk to can only go on with a newer app.
import type { Clock } from '@pitchkin/engine';
import { untrack } from 'svelte';
import { systemClock } from '../ports/clock';
import { log } from '../ports/logger';
import { SHELL_PREFIX, type PageMessage } from '../sw/cache';
import type { App } from './app.svelte';
import { giveBack, opened } from './links';
import { shareLock, webLock, type Limit } from './lock';
import { isPageSeen, reloadPage, watchHands, watchPage } from './page';
import { noteWorker, TOO_SLOW, within } from './wipe';

/**
 * Why a page must not load again now: recovery codes are on the screen, a sign-up waits with a token in
 * memory, a form holds text, a request is on its way that can change who is here, or the person is leaving
 * for another screen, which would be forgotten.
 */
export type HoldReason = 'codes' | 'signup' | 'typing' | 'session' | 'leaving';
/**
 * What there is to say of a new version: it is `ready`; or the server takes nothing from this one any more,
 * and the new one is `held` up by something in this page, or could not be had, so that this one is `stuck`.
 */
export type UpdateState = 'none' | 'ready' | 'held' | 'stuck';

/** What the update asks the app. */
export type UpdateApp = {
  readonly phase: App['phase'];
  readonly last: { readonly status: string } | null;
  readonly unsent: { readonly waiting: number };
};

/** What the update needs of the page around it; each has the real one as its default. */
export type UpdatePorts = {
  clock: Clock;
  /** Calls a function after a time, and gives what takes that back. */
  after: Limit;
  isVisible: () => boolean;
  reload: () => void;
  /** The browser's service workers; some browsers have none in a private window. */
  workers: ServiceWorkerContainer | undefined;
  /** What a tab remembers when it loads again. */
  memory: Pick<Storage, 'getItem' | 'setItem'>;
  /** The build that this page is from. */
  build: string;
  /** Asks the server which build it has; null when it does not say. */
  newest: () => Promise<string | null>;
  /** Finds out which build this page would be from if it loaded again now; null when nobody says. */
  next: () => Promise<string | null>;
};

/** The lock that every tab shares that has something to lose. */
export const HOLD_LOCK = 'pitchkin-hold';
/** How long after the start, or after somebody came back, the page may load again without a word. */
const CHANCE = 3_000;
/** How long a page has to be out of sight so that loading it again surprises nobody. */
const AWAY = 60_000;
/** How long the page waits after a hold has ended: the screen that comes next may open its own. */
const REST = 500;
/** How long the new worker may take to take over. */
const TAKEOVER = 10_000;
/** How long the browser may take to look for a new worker, and that one to load its files. */
const LOOK = 30_000;
const INSTALL = 300_000;
/** How often a page that is seen looks for a new version by itself. */
const HOUR = 3_600_000;
/** When a page that has to be replaced tries again. */
const RETRY = 300_000;
/** The least time between two times that the page loads again for the same cause. */
const SPACING = 60_000;
/** How long the app may take to say what it holds; a version that hangs may only need the next one. */
const STARTUP = 30_000;
/** Where a tab remembers when it loaded again by itself, and when because it had to. */
const STAMPS = { alone: 'updated_at', forced: 'forced_at' } as const;

/** What is to be done once nothing holds it up, the most urgent last. */
const WISHES = ['alone', 'tap', 'forced', 'reload'] as const;
type Wish = (typeof WISHES)[number];
/**
 * What brings a newer version: the `worker` that has it, the `page` of the server, or that page once the
 * worker is `gone`, whose successor cannot be installed here.
 */
type Way = 'worker' | 'page' | 'gone';

/** Asks for the version of a build: the server's, or that of the worker, if one serves this page. */
export async function askVersion(whose: '?server' | ''): Promise<string | null> {
  try {
    const signal = AbortSignal.timeout(LOOK);
    const answer = await fetch(`/_app/version.json${whose}`, { cache: 'no-store', signal });
    const { version } = (await answer.json()) as { version?: unknown };
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

/** The ports of the running app. */
const realPorts = (): UpdatePorts => ({
  clock: systemClock,
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  isVisible: isPageSeen,
  reload: reloadPage,
  workers: navigator.serviceWorker as ServiceWorkerContainer | undefined,
  memory: sessionStorage,
  build: __PK_BUILD_ID__,
  newest: () => askVersion('?server'),
  next: () => askVersion(''),
});

/** Waits until a worker has its files, or could not get them. */
const installed = (worker: ServiceWorker): Promise<void> =>
  new Promise((done) => {
    const look = (): void => {
      if (worker.state !== 'installing' && worker.state !== 'parsed') done();
    };
    worker.addEventListener('statechange', look);
    look();
  });

/** Brings a page to the newest version, and keeps it from loading again while somebody would lose by it. */
export class Updates {
  private readonly given: Partial<UpdatePorts>;
  private real: UpdatePorts | null = null;
  private app = $state.raw<UpdateApp | null>(null);
  private readonly letGoOf: (() => void)[] = [];

  private registration: ServiceWorkerRegistration | null = null;
  /** The worker that was at work when this page began. */
  private first: ServiceWorker | null = null;
  /** Says that this page is older than the worker that it began with. */
  private isOld = false;
  /** Says that there is something newer: a worker that waits or has taken over, or the page of this one. */
  private isReady = $state(false);

  /** How many holds are open for each reason. */
  private holds = $state<Record<HoldReason, number>>({
    codes: 0,
    signup: 0,
    typing: 0,
    session: 0,
    leaving: 0,
  });
  /** Lets go of the lock that the holds of this tab share; null when nothing holds the page. */
  private unshare: (() => Promise<void>) | null = null;
  /** Takes back the end of the last hold, which has not come into force yet. */
  private goOnHolding: (() => void) | null = null;
  private readonly waiters: (() => void)[] = [];

  private wish = $state<Wish | null>(null);
  private isForced = $state(false);
  private isStuck = $state(false);
  /** Ends the wait for the new worker to take over; null when none is asked to. */
  private endTakeover: (() => void) | null = null;
  private isReloading = false;
  /** Takes back the next try to get a newer version. */
  private retry: (() => void) | null = null;
  /** Takes back the next look for one. */
  private nextLook: (() => void) | null = null;

  private startedAt = 0;
  private lookedAt = 0;
  private hiddenAt: number | null = null;
  /** Until when the page may load again without a word; somebody who uses it ends that. */
  private chanceEnds = 0;

  /** Creates it; before `start` it only keeps the holds. */
  constructor(ports: Partial<UpdatePorts> = {}) {
    this.given = ports;
  }

  /** What there is to say of a new version. */
  get state(): UpdateState {
    if (this.isNeeded()) {
      if (this.isStuck) return 'stuck';
      if (this.wish === 'forced' || this.isBusy) return 'held';
    }
    return this.isReady ? 'ready' : 'none';
  }

  /** Says that the person asked for the new version, and that it could not come yet. */
  get asked(): boolean {
    return this.wish === 'tap';
  }
  /** Says whether something in this page would be lost now. */
  get isBusy(): boolean {
    return Object.values(this.holds).some((count) => count > 0);
  }

  /** Watches for new versions, and brings them when that disturbs nobody. */
  start(app: UpdateApp): void {
    this.stop();
    this.app = app;
    const { workers, clock, isVisible } = this.p;
    const now = clock.now();
    this.startedAt = this.lookedAt = now;
    this.hiddenAt = isVisible() ? null : now;
    this.chanceEnds = now + CHANCE;
    const over = new AbortController();
    const { signal } = over;
    workers?.addEventListener('controllerchange', () => this.changed(), { signal });
    void workers?.ready.then((registration) => {
      if (!signal.aborted) this.watch(registration, signal);
    });
    // The worker may have been replaced while this page was starting. Then this one never seems newer.
    if (workers?.controller)
      void this.p.next().then((version) => {
        if (signal.aborted) return;
        this.isOld = version !== null && version !== this.p.build;
        this.look();
      });
    this.letGoOf.push(
      () => over.abort(),
      watchHands(() => (this.chanceEnds = 0)),
      watchPage((what) => {
        if (what === 'seen') this.see();
      }),
      // The app says when it knows what it holds, when all of it is sent, and when it is done with a link.
      $effect.root(() => {
        $effect(() => {
          void [this.isReady, app.phase, app.unsent.waiting, opened.link];
          untrack(() => void this.consider());
        });
      }),
    );
    this.lookLater(HOUR);
  }

  /** Lets go of everything, as when the page is closed. */
  stop(): void {
    for (const letGo of this.letGoOf.splice(0)) letGo();
    this.retry?.();
    this.nextLook?.();
    // Whoever still holds something must not bring a version when that ends.
    this.app = this.wish = null;
    this.endTakeover?.();
  }

  /**
   * Brings the new version because the person asked for it. It waits until their changes are sent, and
   * until nothing in this tab would be lost. What other tabs hold does not count, but they are not loaded
   * again before they let go.
   */
  async apply(): Promise<void> {
    if (!this.isReady) return;
    this.want('tap');
    await this.consider();
  }

  /**
   * Brings the new version because the server takes nothing from this one any more. The changes that wait
   * are not looked at: this version cannot send them, and they stay on the phone for the next one.
   */
  async forceUpdate(): Promise<void> {
    // The answer of the server comes back at every round, while this goes on trying by itself.
    if (this.isForced) return;
    this.isForced = true;
    await this.force();
  }

  /**
   * Keeps the page from loading again, whatever the cause, until the function that it gives is called. What
   * was put off comes a moment after the last one has ended.
   */
  hold(reason: HoldReason): () => void {
    untrack(() => (this.holds[reason] += 1));
    this.goOnHolding?.();
    this.goOnHolding = null;
    this.unshare ??= shareLock(HOLD_LOCK);
    let isOpen = true;
    return () => {
      if (!isOpen) return;
      isOpen = false;
      untrack(() => {
        this.holds[reason] -= 1;
        if (!this.hasHolds()) this.goOnHolding = this.p.after(REST, () => void this.release());
      });
    };
  }

  /** Says whether something keeps the page for one reason. */
  isHeld(reason: HoldReason): boolean {
    return this.holds[reason] > 0;
  }

  /** Settles when nothing in this tab would be lost. */
  free(): Promise<void> {
    return this.isFree() ? Promise.resolve() : new Promise((done) => this.waiters.push(done));
  }

  /** Loads the page again, once, whoever asks. A link that is open comes along. */
  reload(): void {
    if (this.isReloading) return;
    this.isReloading = true;
    giveBack();
    this.p.reload();
  }

  private get p(): UpdatePorts {
    this.real ??= { ...realPorts(), ...this.given };
    return this.real;
  }

  /** Says whether something keeps this page now. */
  private hasHolds(): boolean {
    return untrack(() => this.isBusy);
  }

  /** Says whether nothing keeps this page, and nothing did a moment ago. */
  private isFree(): boolean {
    return this.unshare === null;
  }

  /** Says whether the server still takes nothing from this version. */
  private isNeeded(): boolean {
    return this.isForced && this.app?.last?.status === 'refresh';
  }

  /** Takes note of something to do, unless something more urgent is to be done. */
  private want(wish: Wish): void {
    if (this.wish === null || WISHES.indexOf(wish) > WISHES.indexOf(this.wish)) this.wish = wish;
  }

  /** Ends the last hold: what was put off may come now. */
  private async release(): Promise<void> {
    this.goOnHolding = null;
    // The browser frees a lock in its own time, and until then it would seem that another tab has it.
    await this.unshare?.();
    this.unshare = null;
    if (this.hasHolds() || this.goOnHolding !== null) {
      this.unshare = shareLock(HOLD_LOCK);
      return;
    }
    for (const done of this.waiters.splice(0)) done();
    await this.consider();
  }

  /** Watches the workers of the app. */
  private watch(registration: ServiceWorkerRegistration, signal: AbortSignal): void {
    this.registration = registration;
    noteWorker(registration);
    this.first = registration.active;
    const follow = (worker: ServiceWorker | null): void =>
      worker?.addEventListener('statechange', () => this.look(), { signal });
    registration.addEventListener('updatefound', () => follow(registration.installing), { signal });
    follow(registration.installing);
    follow(registration.waiting);
    this.look();
  }

  /** Looks whether there is a newer worker. */
  private look(): void {
    const { registration } = this;
    const isNewer = registration !== null && (registration.waiting !== null || this.isBehind());
    this.isReady = isNewer || this.isOld;
    // A page that no worker serves is not told by the browser that another one has taken over.
    if (this.endTakeover !== null && this.isBehind()) this.changed();
  }

  /** Says whether another worker is at work than the one that this page began with. */
  private isBehind(): boolean {
    const active = this.registration?.active ?? null;
    return active !== null && active !== this.first;
  }

  /** Has the page loaded again, because the files of its version went with the worker that kept them. */
  private changed(): void {
    // A phone that is being emptied loses its worker, and gets no other one.
    if (this.p.workers?.controller === null && !this.isBehind()) return;
    this.want('reload');
    this.endTakeover?.();
    void this.consider();
  }

  /** Takes note that the page is hidden, or seen again. */
  private see(): void {
    const { clock, isVisible } = this.p;
    const now = clock.now();
    if (!isVisible()) {
      this.hiddenAt ??= now;
      return;
    }
    if (this.hiddenAt !== null && now - this.hiddenAt >= AWAY) this.chanceEnds = now + CHANCE;
    this.hiddenAt = null;
    // A clock that was set back says nothing.
    if (now - this.lookedAt >= HOUR || now < this.lookedAt) this.lookNow();
    void this.consider();
  }

  /** Has the browser look for a newer worker. */
  private lookNow(): void {
    this.lookedAt = this.p.clock.now();
    void this.registration?.update().catch(() => undefined);
  }

  /** Looks once an hour also while the page stays in sight, as on a desk; hidden it waits to be seen. */
  private lookLater(ms: number): void {
    this.nextLook = this.p.after(ms, () => {
      const past = this.p.clock.now() - this.lookedAt;
      const isDue = past >= HOUR || past < 0;
      if (isDue && this.p.isVisible()) this.lookNow();
      this.lookLater(isDue ? HOUR : HOUR - past);
    });
  }

  /** Does what is to be done, as far as nothing stands in its way now. */
  private async consider(): Promise<void> {
    if (this.isReloading || (this.endTakeover !== null && this.wish !== 'reload')) return;
    if (this.wish === null && this.p.clock.now() < this.chanceEnds && this.mayComeAlone()) {
      this.chanceEnds = 0;
      this.want('alone');
    }
    const { wish } = this;
    if (wish === null || !this.isFree()) return;
    // The button waits for the changes.
    if (wish === 'tap' && this.waiting > 0) return;
    this.wish = null;
    if (wish === 'reload') this.reload();
    else if (wish === 'forced') await this.force();
    else if (wish === 'tap') await this.takeOver();
    else await this.comeAlone();
  }

  /** How many changes this version could still send. */
  private get waiting(): number {
    return this.app?.unsent.waiting ?? 0;
  }

  /** Says whether the new version may come without a word, but for what a tab holds. */
  private mayComeAlone(): boolean {
    if (!this.isReady || this.app === null || this.waiting > 0 || this.wasLately('alone'))
      return false;
    // Whoever opens a link looks at what it leads to.
    if (opened.link !== null) return false;
    const { phase } = this.app;
    if (phase === 'booting') return this.p.clock.now() - this.startedAt >= STARTUP;
    // Where the app is broken, only a newer version may be able to start.
    return phase === 'ready' || phase === 'signed_out' || phase === 'broken';
  }

  /** Brings the new version without a word, unless a tab would lose by it: then it waits for another chance. */
  private async comeAlone(): Promise<void> {
    const come = async (): Promise<void> => {
      // Something may have begun while the browser looked at the lock.
      if (this.isFree() && this.mayComeAlone() && this.stamp('alone')) await this.takeOver();
    };
    await webLock.run(HOLD_LOCK, come, { ifFree: true }).catch(() => undefined);
  }

  /** Lets the new worker take over; the page loads again as soon as it has. */
  private async takeOver(): Promise<void> {
    if (this.endTakeover !== null || this.isReloading) return;
    const waiting = this.registration?.waiting ?? null;
    if (waiting === null) {
      if (this.isBehind() || this.isOld) this.reload();
      return;
    }
    await new Promise<void>((done) => {
      // It can still come later, and is not waited for then.
      const inTime = this.p.after(TAKEOVER, done);
      this.endTakeover = () => {
        inTime();
        done();
      };
      waiting.postMessage({ t: 'skip' } satisfies PageMessage);
    });
    this.endTakeover = null;
    this.look();
  }

  /** Brings a newer version whatever waits, or tries again later when there is none to be had. */
  private async force(): Promise<void> {
    const way = this.wasLately('forced') ? null : await this.find();
    if (way !== null && !this.isFree()) {
      this.isStuck = false;
      this.want('forced');
      return;
    }
    // A tab that cannot remember that it loaded again would do so without an end.
    if (way !== null && this.stamp('forced')) {
      this.isStuck = false;
      if (way === 'worker') await this.takeOver();
      else {
        if (way === 'gone') await this.dropWorker();
        // Something may have begun while the worker was taken off.
        this.want('reload');
        await this.consider();
      }
    }
    if (this.isReloading || this.wish === 'reload') return;
    this.isStuck = true;
    log('update_failed');
    this.retry = this.p.after(RETRY, () => {
      // The server may take what this version sends again.
      if (this.isNeeded()) void this.force();
      else this.isForced = this.isStuck = false;
    });
  }

  /** Finds what brings a newer version; null when nothing does now. */
  private async find(): Promise<Way | null> {
    const { registration } = this;
    const { workers, newest, next, build } = this.p;
    if (registration !== null) {
      // One file that did not come fails the whole of it, so it gets a second try at once.
      const isFailed =
        (await this.fetchWorker(registration)) && (await this.fetchWorker(registration));
      if (this.isReady) return 'worker';
      if (!isFailed) {
        // This page may be older than the worker that it took for its own, as when it began in between.
        const version = await next();
        return version === null || version === build ? null : 'page';
      }
    }
    const there = await newest();
    if (there === null || there === build) return null;
    // A phone with too little room for two versions would keep the old one for good.
    return workers?.controller ? 'gone' : 'page';
  }

  /**
   * Has the browser look for a newer worker, and waits until that has its files.
   *
   * @returns Whether there is one that could not be had.
   */
  private async fetchWorker(registration: ServiceWorkerRegistration): Promise<boolean> {
    const { after } = this.p;
    try {
      await within(LOOK, registration.update(), after);
    } catch (error) {
      this.look();
      return !this.isReady && (error as Error).message !== TOO_SLOW;
    }
    const { installing } = registration;
    if (installing !== null)
      try {
        await within(INSTALL, installed(installing), after);
      } catch {
        // It is slow, and may be ready the next time.
        return false;
      }
    this.look();
    return installing?.state === 'redundant' && !this.isReady;
  }

  /**
   * Takes the worker and its files off the phone, so that the page and all that it needs come from the
   * server. That page asks for the worker anew. Notices end with it, and the app turns them on again.
   */
  private async dropWorker(): Promise<void> {
    const drop = async (): Promise<void> => {
      await this.registration?.unregister();
      for (const name of await caches.keys())
        if (name.startsWith(SHELL_PREFIX)) await caches.delete(name);
    };
    await within(TAKEOVER, drop(), this.p.after).catch(() => undefined);
  }

  /** Says whether the page loaded again for this cause a moment ago. */
  private wasLately(cause: keyof typeof STAMPS): boolean {
    try {
      const past = this.p.clock.now() - Number(this.p.memory.getItem(STAMPS[cause]) ?? Number.NaN);
      return past >= 0 && past < SPACING;
    } catch {
      return false;
    }
  }

  /** Remembers beyond the page that it loads again now; false when the tab cannot. */
  private stamp(cause: keyof typeof STAMPS): boolean {
    try {
      this.p.memory.setItem(STAMPS[cause], String(this.p.clock.now()));
      return true;
    } catch {
      return false;
    }
  }
}

/** The updates of this page. */
export const update = new Updates();
/** Brings the new version because the server takes nothing from this one any more. */
export const forceUpdate = (): Promise<void> => update.forceUpdate();
/** Keeps this page from loading again until the function that it gives is called. */
export const hold = (reason: HoldReason): (() => void) => update.hold(reason);
/** Says whether something keeps this page from loading again for one reason. */
export const isHeld = (reason: HoldReason): boolean => update.isHeld(reason);
