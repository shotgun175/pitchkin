// The one place of the running app that hears of the page as a whole, or leads the browser to another one.
import type { WorkerMessage } from '../sw/cache';

/** Loads the page again as it is. */
export const reloadPage = (): void => location.reload();

/** How long the files of the app may take before the page loads again without them. */
const FILES = 3_000;

/**
 * Asks once for every file of the app that this page wanted. Safari does not ask again for one that it failed
 * to load, also not after the page has loaded again, until a plain request for it was answered.
 */
export async function askForFiles(): Promise<void> {
  const files = document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]');
  const signal = AbortSignal.timeout(FILES);
  await Promise.allSettled([...files].map(({ href }) => fetch(href, { signal })));
}

/** Leaves this page for the start of the app, which loads everything anew. */
export const goHome = (): void => location.replace('/');

/** Says whether the page shows a path now. */
export const isAt = (path: string): boolean => location.pathname === path;

/** Moves the focus to the heading of the screen, so that a screen reader reads what has changed. */
export const focusHeading = (): void =>
  document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });

/** Moves the focus to the first thing on the screen that a selector finds, where that is what comes next. */
export const focusOn = (selector: string): void =>
  document.querySelector<HTMLElement>(`main ${selector}`)?.focus();

/** Goes back by one entry of the history, as the phone's Back does. */
export const goBack = (): void => history.back();

/** What has the focus now. */
export const focused = (): Element | null => document.activeElement;

/**
 * Does for a form what "next" on the last key of the phone's keyboard says, which submits the form instead:
 * goes from the field with the focus to the one after it.
 *
 * @returns Whether that key was meant. The form is not to be sent then, and nothing is wrong with it.
 */
export function goesNext(): boolean {
  const from = focused();
  // Not every WebKit has the property of that name.
  if (!(from instanceof HTMLInputElement) || from.getAttribute('enterkeyhint') !== 'next')
    return false;
  const fields = [...(from.form?.elements ?? [])].filter((one) => one instanceof HTMLInputElement);
  const next = fields[fields.indexOf(from) + 1];
  next?.focus();
  return next !== undefined;
}

/**
 * Moves the focus to the field that something is wrong with, unless the person has gone on to something else.
 *
 * @param since What had the focus when the form was sent.
 */
export function focusWrong(since: Element | null): void {
  const now = focused();
  if (now !== null && now !== document.body && now !== since) return;
  document.querySelector<HTMLElement>('main [aria-invalid="true"]')?.focus();
}

/**
 * Moves the focus to the heading when what has it now goes off the page, or when nothing has it. Browsers do
 * neither, and then a screen reader starts from the top without a word. It looks until the focus has moved, or
 * until the function that it gives is called.
 */
export function keepFocus(): () => void {
  const holder = document.activeElement;
  const isNowhere = (one: Element | null): boolean => one === null || one === document.body;
  // A button in a sheet that has closed may have the focus for a moment more, though nobody sees it.
  const isLost = (one: Element | null): boolean =>
    isNowhere(one) || one?.isConnected === false || one?.getClientRects().length === 0;
  let isOver = false;
  const stop = (): void => {
    isOver = true;
    watch.disconnect();
  };
  const look = (): void => {
    const now = document.activeElement;
    if (isOver || (now === holder && !isLost(now))) return;
    stop();
    if ((now === holder || isNowhere(now)) && isLost(holder)) focusHeading();
  };
  const watch = new MutationObserver(look);
  watch.observe(document.body, { childList: true, subtree: true });
  queueMicrotask(look);
  return stop;
}

/** Says whether somebody can see the page now. */
export const isPageSeen = (): boolean => document.visibilityState === 'visible';

/** Calls a function when the browser has drawn what is on the page now. It draws nothing while nobody sees it. */
export function afterDrawing(tell: () => void): void {
  // The frame is drawn right after its callbacks, so the next turn is the first one after it.
  const next = (): void => void setTimeout(tell, 0);
  if (isPageSeen()) requestAnimationFrame(next);
  else next();
}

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
  hearWorker(({ t }) => {
    if (t === 'pushed') tell('push');
  }, signal);
  return () => over.abort();
}

/** Hears what the service worker says. */
function hearWorker(tell: (message: Partial<WorkerMessage>) => void, signal: AbortSignal): void {
  // A browser may have none, as in a private window of Firefox.
  (navigator.serviceWorker as ServiceWorkerContainer | undefined)?.addEventListener(
    'message',
    ({ data }: MessageEvent<Partial<WorkerMessage> | null>) => tell(data ?? {}),
    { signal },
  );
}

/** Tells where a notice leads that the person tapped while this page was open, until the function that it gives is called. */
export function watchTaps(tell: (path: string) => void): () => void {
  const over = new AbortController();
  hearWorker((message) => {
    if (message.t === 'open' && message.path !== undefined) tell(message.path);
  }, over.signal);
  return () => over.abort();
}
