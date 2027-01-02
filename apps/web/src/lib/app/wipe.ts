import { DB_NAME } from '../db/peek';
import { log } from '../ports/logger';
import { systemRng } from '../ports/rng';
import { RECEIPTS } from '../sw/cache';
import { CHANNEL, type Told, type WhyWiped } from './channel';
import { realLimit, type Limit } from './lock';

/**
 * A sign-out was begun, and is not finished before this is gone. localStorage has one other key, the note
 * of what was given up to come in (`gave-up.ts`), which every wipe deletes.
 */
export const PENDING = 'pending_signout';

/**
 * What a wipe empties, in this order. The bills and the pictures of receipts go before the browser is asked
 * about notices: there is one whose page breaks down over that question, and every new start would come to it
 * again. The notices that are shown go after the push, which could bring one more, and the worker, which has
 * both, after them.
 */
export type WipeStep =
  'badge' | 'tabs' | 'database' | 'caches' | 'push' | 'notices' | 'worker' | 'storage';

/** How long one step may take: a browser that hangs must not keep the others from being done. */
const PATIENCE = 3_000;

/** The message of an error when something took too long. */
export const TOO_SLOW = 'too_slow';

/** Who began a sign-out: a person here, or somebody elsewhere, of whom the server told. */
type From = 'here' | 'elsewhere';

/** The marker of the sign-out that was begun; null when there is none. */
export const marker = (): string | null => localStorage.getItem(PENDING);
/** Says whether the marker is of a tab that has heard of a sign-out elsewhere. */
export const isFromElsewhere = (): boolean => marker()?.startsWith('elsewhere:') === true;
/** Says that a sign-out was begun on this phone. */
export const hasMarker = (): boolean => marker() !== null;
/**
 * Takes note that a sign-out has begun, unless there is a note already. Each one has a value of its own. By
 * that a page that stood still in the middle sees that another one has finished meanwhile, and that what is
 * here now may be somebody else's. Any other value, as of an older version, is as good a marker.
 *
 * @returns Whether the phone took it; one that has no room is emptied all the same, and asked again then.
 */
export function setMarker(from: From = 'here'): boolean {
  try {
    const own = systemRng.fill(new Uint8Array(12)).join('-');
    if (!hasMarker()) localStorage.setItem(PENDING, `${from}:${own}`);
    return true;
  } catch {
    return false;
  }
}
/** Takes note that the sign-out is finished. */
export const clearMarker = (): void => localStorage.removeItem(PENDING);
/**
 * Takes the marker back of a phone that was signed out from elsewhere, because somebody has just come in:
 * the tab that is about to empty it leaves it to them. What a person asked for here stays.
 */
export function yieldMarker(): void {
  if (isFromElsewhere()) clearMarker();
}
/**
 * Says that the marker by which a sign-out was begun is gone. A phone that had no room for one had none, and
 * then one that is there now is of another sign-out.
 */
export const isGone = (mark: string | null): boolean => marker() !== mark;

/** Waits for something, but not for longer than a time; it rejects when that is over. */
export function within<T>(ms: number, work: Promise<T>, limit: Limit = realLimit): Promise<T> {
  return new Promise((done, fail) => {
    const inTime = limit(ms, () => fail(new Error(TOO_SLOW)));
    work.then(done, fail).finally(inTime);
  });
}

/** The workers of the app; some browsers have none in a private window. */
const workers = async (): Promise<readonly ServiceWorkerRegistration[]> =>
  (await (navigator.serviceWorker as ServiceWorkerContainer | undefined)?.getRegistrations()) ?? [];

/** The worker that this page was told of. */
let known: ServiceWorkerRegistration | null = null;
/** Takes note of the worker that serves the app from now on. */
export const noteWorker = (registration: ServiceWorkerRegistration | null): void => {
  known = registration;
};

/** Closes the notices of the app that are shown. A browser without notices has no list of them. */
export async function closeNotices(): Promise<void> {
  for (const worker of (await workers()) as readonly Partial<ServiceWorkerRegistration>[])
    for (const notice of (await worker.getNotifications?.()) ?? []) notice.close();
}

/** Deletes a database. When something still holds it, it goes as soon as that lets go. */
const deleteDatabase = (name: string): Promise<void> =>
  new Promise((done, fail) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => done();
    request.onerror = () => fail(new Error('not_deleted'));
  });

/** What each step does. One whose target is gone already has nothing to do. */
const stepsFor = (
  name: string,
  own: BroadcastChannel | null,
  why: WhyWiped,
  begun: string | null,
  isOver: () => boolean,
): Record<WipeStep, () => Promise<unknown>> => ({
  badge: async () => {
    await (navigator as { clearAppBadge?: () => Promise<void> }).clearAppBadge?.();
  },
  tabs: async () => {
    const channel = own ?? new BroadcastChannel(CHANNEL);
    channel.postMessage({ t: 'wipe', why, mark: begun } satisfies Told);
    if (own === null) channel.close();
    await Promise.resolve();
  },
  database: () => deleteDatabase(name),
  caches: async () => {
    for (const key of await caches.keys()) await caches.delete(key);
  },
  push: async () => {
    for (const { pushManager } of await workers()) {
      const subscription = await (pushManager as PushManager | undefined)?.getSubscription();
      // The page may have stood still meanwhile, and then this may be somebody else's.
      if (!isOver()) await subscription?.unsubscribe();
    }
  },
  notices: closeNotices,
  worker: async () => {
    const listed = await workers();
    for (const worker of listed) await worker.unregister();
    // WebKit lists none in a page that follows one whose worker was ended. One that stays without its files never
    // fetches them again, so the next person would have no app without a network.
    if (listed.length === 0) await known?.unregister();
  },
  storage: async () => {
    // The router keeps where each page was scrolled to for as long as the tab is open.
    sessionStorage.clear();
    for (const key of Object.keys(localStorage)) if (key !== PENDING) localStorage.removeItem(key);
    await Promise.resolve();
  },
});

/**
 * Deletes all that the app keeps on this phone, but for the marker of a sign-out. Every step is tried,
 * whatever becomes of the others; one that fails is logged by its name.
 *
 * @param name The database.
 * @param o.own The channel of this tab, which does not hear what it says itself.
 * @param o.why What the other tabs are told.
 * @param o.begun The marker of the sign-out as it began, which the others are told as well. The browser may have
 *   deleted it since, with the answer of the server. The one that is there now, when nothing is said.
 * @param o.limit Ends a step that takes too long.
 * @param o.mark The marker by which it was begun. Once that is gone nothing more is done.
 * @param o.turn Waits until this tab may go on, before the others are told and what the person made goes.
 *   After false nothing more is done.
 * @returns The steps that failed and whose data may still be there; none when the phone is clean.
 */
export async function wipePhone(
  name: string = DB_NAME,
  o: {
    own?: BroadcastChannel | null;
    why?: WhyWiped;
    begun?: string | null;
    limit?: Limit;
    mark?: string | null;
    turn?: () => Promise<boolean>;
  } = {},
): Promise<WipeStep[]> {
  const failed: WipeStep[] = [];
  const isOver = (): boolean => o.mark !== undefined && isGone(o.mark);
  const steps = stepsFor(name, o.own ?? null, o.why ?? 'other_tab', o.begun ?? marker(), isOver);
  for (const [step, run] of Object.entries(steps) as [WipeStep, () => Promise<unknown>][]) {
    if (step === 'tabs' && (await o.turn?.()) === false) return [];
    // Nothing may be waited for between this look and the step, or another tab could finish in between.
    if (isOver()) return [];
    try {
      await within(PATIENCE, run(), o.limit);
    } catch {
      log(`wipe_failed_${step}`);
      failed.push(step);
    }
  }
  const left: WipeStep[] = [];
  for (const step of failed) if (await isLeft(step, name, o.limit)) left.push(step);
  return left;
}

/** Says whether something of the person is still there after a step that failed. */
async function isLeft(step: WipeStep, name: string, limit?: Limit): Promise<boolean> {
  const look = async (): Promise<boolean> => {
    switch (step) {
      case 'push':
      case 'worker':
        return (await workers()).length > 0;
      case 'caches':
        return (await caches.keys()).length > 0;
      case 'database':
        return (await indexedDB.databases()).some((each) => each.name === name);
      case 'storage':
        return (
          sessionStorage.length > 0 || Object.keys(localStorage).some((key) => key !== PENDING)
        );
      default:
        return false;
    }
  };
  // Where the browser refuses the look too, the app could keep nothing, and nobody may be locked out for
  // that. A browser that does not answer, or that keeps a database, may have something.
  return within(PATIENCE, look(), limit).catch(
    (error: unknown) => step === 'database' || (error as Error).message === TOO_SLOW,
  );
}

/** Lists what the app has on this phone still, for the tests and the diagnostics. */
export async function leftovers(name: string = DB_NAME): Promise<string[]> {
  const databases = await indexedDB.databases();
  return [
    ...databases.filter((each) => each.name === name).map(() => `database:${name}`),
    ...(await caches.keys()).map((key) => `cache:${key}`),
    ...(await workers()).map(({ scope }) => `worker:${scope}`),
    ...Object.keys(localStorage).map((key) => `storage:${key}`),
    ...Object.keys(sessionStorage).map((key) => `session:${key}`),
  ];
}

/** Deletes the pictures of receipts that were kept to be sent. */
export const dropReceipts = async (): Promise<void> => void (await caches.delete(RECEIPTS));
