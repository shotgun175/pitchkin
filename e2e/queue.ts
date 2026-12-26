import type { BrowserContext, Page, Route } from '@playwright/test';
import { newEntityId, newShortId, type PhoneOp, type SyncRequest } from '@pitchkin/engine';
import { clock } from './ports/clock';
import { rng } from './ports/rng';

/** A change without what every change has. */
type Change = { id: string; k: 'comment.add' | 'seat.add'; e: string; s: object };

/** Puts changes into the queue of a phone, in this order. */
async function queue(page: Page, g: string, changes: readonly Change[]): Promise<void> {
  await page.evaluate(
    async ([group, all, at]) => {
      const answer = <T>(request: IDBRequest<T>): Promise<T> =>
        new Promise((done, failed) => {
          request.onsuccess = () => done(request.result);
          request.onerror = () => failed(new Error('the database of the phone does not answer'));
        });
      type Meta = { value: { identity?: { tag: string; account: string | null } | null } };
      type Group = { member: { seat: string } };
      const db = await answer(indexedDB.open('pitchkin'));
      const tx = db.transaction(['outbox', 'meta', 'groups'], 'readwrite');
      const meta = (await answer(tx.objectStore('meta').getAll())) as Meta[];
      const me = meta.map(({ value }) => value.identity).find((who) => who != null);
      const { member } = (await answer(tx.objectStore('groups').get(group))) as Group;
      for (const [index, change] of all.entries())
        await answer(
          tx.objectStore('outbox').put({
            ...{ id: change.id, n: index + 1, g: group, weight: 1, queuedAt: at, tries: 0 },
            reason: null,
            op: { ...change, g: group, at },
            by: { ...me, seat: member.seat },
          }),
        );
      db.close();
    },
    [g, changes, clock.now()] as const,
  );
}

/**
 * Puts comments into the queue of a phone, as if somebody had made them there without a network. The page has
 * to load again before it knows of them, and it sends them as soon as it can.
 *
 * @param page A page of the app on a phone that has the group and no network.
 * @param g The group.
 * @param count How many.
 */
export function queueComments(page: Page, g: string, count: number): Promise<void> {
  const changes = Array.from({ length: count }, (_, index): Change => {
    const tail = String(index + 1).padStart(12, '0');
    const [id, e] = [`0199f2a0-0000-7000-9000-${tail}`, `0199f2a0-0000-7000-8000-${tail}`];
    return { id, k: 'comment.add', e, s: { on: e, text: 'Thanks' } };
  });
  return queue(page, g, changes);
}

/**
 * Puts new people into the queue of a phone, as `queueComments` does with comments.
 *
 * @returns The ids of the changes, in order.
 */
export async function queuePeople(
  page: Page,
  g: string,
  names: readonly string[],
): Promise<string[]> {
  const changes = names.map((name): Change => ({
    id: newEntityId(clock, rng),
    k: 'seat.add',
    e: newShortId(rng),
    s: { name, st: 'active' },
  }));
  await queue(page, g, changes);
  return changes.map(({ id }) => id);
}

/** Takes the network from a phone: the browser says so, and no request to the API gets through either. */
export async function cutOff(context: BrowserContext): Promise<() => Promise<void>> {
  const refuse = (route: Route): Promise<void> => route.abort('internetdisconnected');
  await context.route('**/api/**', refuse);
  await context.setOffline(true);
  return async () => {
    await context.unroute('**/api/**', refuse);
    await context.setOffline(false);
  };
}

/**
 * Lists the changes of every request to the sync that has some, from now on. A phone also asks without any:
 * who is here, and what is new.
 */
export function sentBy(context: BrowserContext): PhoneOp[][] {
  const sent: PhoneOp[][] = [];
  context.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/api/sync') return;
    const { ops } = request.postDataJSON() as SyncRequest;
    if (ops.length > 0) sent.push(ops);
  });
  return sent;
}

/** Waits until the service worker has the app, so that it opens without a network. */
export async function hasWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}
