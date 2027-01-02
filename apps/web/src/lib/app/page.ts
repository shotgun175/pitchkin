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

/**
 * Gives an element the focus. WebKit still takes for hidden what was so until a moment ago, and does nothing,
 * unless somebody has asked where the element is and how it looks.
 */
function focusShown(one: HTMLElement | null): void {
  if (one === null) return;
  one.getBoundingClientRect();
  void getComputedStyle(one).visibility;
  one.focus({ preventScroll: true });
}

/** Moves the focus to the heading of the screen, so that a screen reader reads what has changed. */
export const focusHeading = (): void => focusShown(document.querySelector<HTMLElement>('main h1'));

/** Moves the focus to the title of the open sheet, or to the heading of the screen when there is none. */
function focusFront(): void {
  // An open sheet lets nothing outside it have the focus. The inner one of two comes last.
  const sheet = [...document.querySelectorAll<HTMLElement>('dialog[open] h2')].at(-1);
  if (sheet === undefined) focusHeading();
  else focusShown(sheet);
}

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

/** The heading that got the focus because the button that was pressed went: nobody has chosen that. */
let kept: Element | null = null;

/**
 * Moves the focus to the field that something is wrong with, unless the person has gone on to something else.
 *
 * @param since What had the focus when the form was sent.
 */
export function focusWrong(since: Element | null): void {
  const now = focused();
  const isNowhere = now === null || now === document.body;
  if (!isNowhere && now !== since && now !== kept) return;
  document.querySelector<HTMLElement>('main [aria-invalid="true"]')?.focus();
}

/**
 * Moves the focus to the heading in front when what has it now goes off the page, or when nothing has it. Browsers do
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
    if ((now === holder || isNowhere(now)) && isLost(holder)) {
      focusFront();
      kept = focused();
    }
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

/** How long a page that comes back waits for a look that hangs. */
const COVERED = 3_000;

/**
 * Has a look taken at who is here when the browser brings this page back as it was left, out of its memory.
 * Somebody may have signed out or come in meanwhile, of which such a page hears nothing. It is covered from
 * the moment in which it is put away until the look has ended, and then the focus goes back to where it was.
 *
 * @param look Ends when what the page shows is true again.
 * @param isLeaving Says that somebody is about to sign out. The look waits for that, and has an end of its own.
 * @returns A function that ends this.
 */
export function watchReturn(
  look: () => Promise<void>,
  isLeaving: () => boolean = () => false,
): () => void {
  const over = new AbortController();
  const { signal } = over;
  const { dataset } = document.documentElement;
  const uncover = (): boolean => delete dataset['away'];
  let times = 0;
  /** What had the focus, and the heading of the screen, when the page was covered. */
  let had: Element | null = null;
  let title: Element | null = null;
  /** Gives the focus back, which nothing that is covered can hold. */
  function giveBack(): void {
    if (had instanceof HTMLElement && had !== document.body) {
      focusShown(had);
      if (focused() === had && !isOff(had)) return;
    } else if (title === null || title.isConnected) return;
    focusFront();
  }
  addEventListener(
    'pagehide',
    ({ persisted }) => {
      if (!persisted) return;
      times += 1;
      if (dataset['away'] === undefined) {
        had = focused();
        title = document.querySelector('main h1');
      }
      // app.css hides what is marked so.
      dataset['away'] = '';
    },
    { signal },
  );
  addEventListener(
    'pageshow',
    () => {
      // Not every browser says so when it brings a page back, and what is covered must not stay so.
      if (dataset['away'] === undefined) return;
      const mine = times;
      const end = (): void => {
        clearTimeout(late);
        // It may have ended, or been put away again.
        if (mine !== times || dataset['away'] === undefined) return;
        uncover();
        giveBack();
      };
      const giveUp = (): void => {
        if (isLeaving()) late = setTimeout(giveUp, COVERED);
        else end();
      };
      let late = setTimeout(giveUp, COVERED);
      void look().then(end, end);
    },
    { signal },
  );
  return () => {
    over.abort();
    uncover();
  };
}

/**
 * Says whether an element cannot hold the focus any more. Browsers take it away from such a one only with the
 * next frame, and until then they name it as the one that has it.
 */
const isOff = (one: Element): boolean =>
  one.getClientRects().length === 0 ||
  getComputedStyle(one).visibility !== 'visible' ||
  one.matches(':disabled');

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
