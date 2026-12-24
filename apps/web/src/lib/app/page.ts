// The one place of the running app that hears of the page as a whole, or leads the browser to another one.
import type { WorkerMessage } from '../sw/cache';

/** Loads the page again as it is. */
export const reloadPage = (): void => location.reload();

/** Leaves this page for the start of the app, which loads everything anew. */
export const goHome = (): void => location.replace('/');

/** Says whether somebody can see the page now. */
export const isPageSeen = (): boolean => document.visibilityState === 'visible';

/** Calls a function whenever somebody touches the page, types or scrolls, until the function that it gives is called. */
export function watchHands(tell: () => void): () => void {
  const over = new AbortController();
  for (const what of ['pointerdown', 'keydown', 'click', 'wheel', 'input'])
    addEventListener(what, tell, { signal: over.signal, capture: true, passive: true });
  return () => over.abort();
}

/** What happens to a page. */
export type PageEvent = 'online' | 'offline' | 'seen' | 'push';

/** Tells what happens to the page, until the function that it gives is called. */
export function watchPage(tell: (what: PageEvent) => void): () => void {
  const over = new AbortController();
  const { signal } = over;
  addEventListener('online', () => tell('online'), { signal });
  addEventListener('offline', () => tell('offline'), { signal });
  document.addEventListener('visibilitychange', () => tell('seen'), { signal });
  // A browser may have none, as in a private window of Firefox.
  (navigator.serviceWorker as ServiceWorkerContainer | undefined)?.addEventListener(
    'message',
    ({ data }: MessageEvent<Partial<WorkerMessage> | null>) => {
      if (data?.t === 'pushed') tell('push');
    },
    { signal },
  );
  return () => over.abort();
}
