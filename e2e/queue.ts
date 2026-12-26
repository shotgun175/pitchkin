import type { Page } from '@playwright/test';
import { clock } from './ports/clock';

/**
 * Puts changes into the queue of a phone, as if somebody had made them there without a network. The page has
 * to load again before it knows of them, and it sends them as soon as it can.
 *
 * @param page A page of the app on a phone that has the group and no network.
 * @param g The group.
 * @param count How many.
 */
export async function queueComments(page: Page, g: string, count: number): Promise<void> {
  await page.evaluate(
    async ([group, many, at]) => {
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
      for (let n = 1; n <= many; n += 1) {
        const tail = String(n).padStart(12, '0');
        const [id, e] = [`0199f2a0-0000-7000-9000-${tail}`, `0199f2a0-0000-7000-8000-${tail}`];
        await answer(
          tx.objectStore('outbox').put({
            ...{ id, n, g: group, weight: 1, queuedAt: at, tries: 0, reason: null },
            op: { id, g: group, at, k: 'comment.add', e, s: { on: e, text: 'Thanks' } },
            by: { ...me, seat: member.seat },
          }),
        );
      }
      db.close();
    },
    [g, count, clock.now()] as const,
  );
}

/** Waits until the service worker has the app, so that it opens without a network. */
export async function hasWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}
