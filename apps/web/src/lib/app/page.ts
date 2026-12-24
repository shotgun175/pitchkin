// The one place of the running app that hears of the page as a whole, or leads the browser to another one.

/** Loads the page again as it is. */
export const reloadPage = (): void => location.reload();

/** Leaves this page for the start of the app, which loads everything anew. */
export const goHome = (): void => location.replace('/');

/** Says whether somebody can see the page now. */
export const isPageSeen = (): boolean => document.visibilityState === 'visible';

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
    ({ data }: MessageEvent<{ t?: unknown } | null>) => {
      if (data?.t === 'push') tell('push');
    },
    { signal },
  );
  return () => over.abort();
}
