import type { BrowserContext, ConsoleMessage, Page } from '@playwright/test';
import { ORIGIN } from './people';

/** What Chromium and WebKit write when a request is made without a network. */
const UNSENT = [
  'Failed to load resource: net::ERR_INTERNET_DISCONNECTED',
  'Failed to load resource: WebKit encountered an internal error',
];
/** What WebKit writes when the start of the app takes some seconds, as on a busy computer. */
const PRELOADED =
  /^The resource http:\/\/localhost:\d+\/_app\/immutable\/[\w./-]+ was preloaded using link preload but not used within a few seconds from the window's load event\. Please make sure it wasn't preloaded for nothing\.$/;
/** What Firefox writes when a test looks at a page that is still loading. The script that it names is Playwright's. */
const LOOKED_AT =
  /^\[JavaScript Warning: "Layout was forced before the page was fully loaded\. If stylesheets are not yet loaded this may cause a flash of unstyled content\." \{file: "debugger eval code" line: \d+\}\]$/;

/**
 * What Chromium writes on Linux, where it has no Bluetooth for pages and so does not know the word. The header
 * names it for the systems where it does.
 */
const NO_BLUETOOTH = "Error with Permissions-Policy header: Unrecognized feature: 'bluetooth'.";

/**
 * What WebKit writes when a page begins to ask for a sync while it is being put away for another page. A
 * request that was under way before that is cut off without a word. Nothing is lost with either: the changes
 * wait on the phone, and the next page sends them.
 */
export const TOO_LATE = `Fetch API cannot load ${ORIGIN.replace('//', ' /')}/api/sync due to access control checks.`;

/** Where the app asks what a link is for, that of a group and that of an invite. */
const LINKS = [`${ORIGIN}/api/join/peek`, `${ORIGIN}/api/invites/check`];

/**
 * Says whether a message of the console means that something is wrong. The browser itself writes an error for
 * each answer that refuses something, and every start of a phone that is not signed in gets a 401.
 *
 * @param message The message.
 * @param isOffline Whether the phone has no network on purpose, so that the browser says so of the API too.
 * @param isStrict Whether nothing but that start is expected, or one with the link of a group or an invite
 *   that nobody made. Then every other refusal is a fault, and a warning too: that is all that Firefox has for
 *   a directive and Chromium for a feature that it does not know.
 * @param where The engine and the system it runs on, as in "chromium on linux".
 */
export function isFault(
  message: Pick<ConsoleMessage, 'type' | 'text' | 'location'>,
  isOffline: boolean,
  isStrict = false,
  where = '',
): boolean {
  if (message.type() === 'warning') {
    if (where === 'chromium on linux' && message.text() === NO_BLUETOOTH) return false;
    return isStrict && ![PRELOADED, LOOKED_AT].some((harmless) => harmless.test(message.text()));
  }
  if (message.type() !== 'error') return false;
  const { url } = message.location();
  if (!url.startsWith(`${ORIGIN}/api/`)) return true;
  let expected = /\bstatus of 4\d\d\b/;
  if (isStrict) expected = LINKS.includes(url) ? /\bstatus of 404\b/ : /\bstatus of 401\b/;
  const isRefusal = expected.test(message.text());
  return !isRefusal && !(isOffline && UNSENT.includes(message.text()));
}

/** Keeps note of the pages of a context whose place another page is about to take. */
function watchLeaving(context: BrowserContext): Set<Page | null> {
  const leaving = new Set<Page | null>();
  const watch = (page: Page): void => {
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) leaving.add(page);
    });
    page.on('domcontentloaded', () => leaving.delete(page));
  };
  for (const page of context.pages()) watch(page);
  context.on('page', watch);
  return leaving;
}

/** Adds to a list what goes wrong in the pages of a context from now on, also errors that nobody caught. */
export function listen(
  context: BrowserContext,
  faults: string[],
  isOffline: boolean,
  isStrict = false,
): void {
  const where = `${context.browser()?.browserType().name() ?? ''} on ${process.platform}`;
  context.on('console', (message) => {
    if (isFault(message, isOffline, isStrict, where)) faults.push(message.text());
  });
  const leaving = watchLeaving(context);
  context.on('weberror', (error) => {
    const text = String(error.error());
    if (text !== TOO_LATE || !leaving.has(error.page())) faults.push(text);
  });
}

/** Collects what the API refuses in the pages of a context from now on, each once, as "404 /api/join/peek". */
export function refusalsOf(context: BrowserContext): Set<string> {
  const refusals = new Set<string>();
  context.on('response', (answer) => {
    const { origin, pathname } = new URL(answer.url());
    if (origin === ORIGIN && pathname.startsWith('/api/') && answer.status() >= 400)
      refusals.add(`${answer.status()} ${pathname}`);
  });
  return refusals;
}

/** What the content policy refused, by directive, as static/tt.js counts it. */
export const refusedIn = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(
    () => (window as { __pkCsp?: Record<string, number> }).__pkCsp ?? { 'nobody counts': 1 },
  );

/**
 * Has every page of a context write to its console what it counts for the first time, so that `listen` hears of
 * it. The count goes with its page, and when the app catches the error of a string that was refused, no browser
 * says a word about it.
 */
export async function hearRefusals(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const speaks = new Proxy(
      {},
      {
        set: (_, name, value: unknown, counts: object) => {
          // eslint-disable-next-line no-console -- the console of the page is where the tests listen
          console.error(`the content policy refused ${String(name)}`);
          return Reflect.defineProperty(counts, name, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        },
      },
    );
    // An object asks what it comes from before it takes a name that it does not have yet.
    Object.defineProperty(window, '__pkCsp', {
      configurable: true,
      set: (counts: object) =>
        Object.defineProperty(window, '__pkCsp', { value: Object.setPrototypeOf(counts, speaks) }),
    });
  });
}
