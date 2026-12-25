// The kill switch: a worker that takes the offline app off every phone that has it, whatever state it is in.
// The browser fetches it by itself at the next opening, so it works although no page of the app does. What
// the person made and has not sent is in the database and in the cache of receipts, which it leaves alone.
import { self } from '$app/service-worker';
import { RECEIPTS } from './lib/sw/cache';

/** How long one step may take: storage that hangs must not keep the others from being done. */
const PATIENCE = 5_000;

/** Tries a step, and goes on after a while whatever becomes of it. */
const attempt = (step: () => Promise<unknown>): Promise<unknown> =>
  Promise.race([
    step().catch(() => undefined),
    new Promise((done) => setTimeout(done, PATIENCE, undefined)),
  ]);

/** Deletes every cache, but for what the person made. */
async function dropCaches(): Promise<void> {
  const names = (await caches.keys()).filter((name) => name !== RECEIPTS);
  await Promise.allSettled(names.map((name) => caches.delete(name)));
}

/** Loads the open pages again, from the server now. */
async function reloadPages(): Promise<void> {
  for (const page of await self.clients.matchAll({ type: 'window' })) {
    // With a fragment the address would only move within the page that is open. It may be the secret of a
    // link, which the person needs still, so another query makes it a new address.
    const address = new URL(page.url);
    if (address.hash !== '') address.searchParams.set('again', '1');
    // Not waited for: a page that hangs must not keep the worker.
    void page.navigate(address.href).catch(() => undefined);
  }
}

self.addEventListener('install', () => void self.skipWaiting());

self.addEventListener('activate', (event) => {
  const leave = async (): Promise<void> => {
    await attempt(dropCaches);
    await attempt(() => self.registration.unregister());
    await attempt(reloadPages);
  };
  event.waitUntil(leave());
});
