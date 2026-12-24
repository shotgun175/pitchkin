import { test as base, expect, type BrowserContext } from '@playwright/test';
import { makePeople, PWNED_RANGE, type People, type Phone } from './people';
import { handOut, TAKEN, type Link } from './stack';

/** Options a Playwright project can set for Pitchkin's fixtures. */
export type PitchkinOptions = { standalone: boolean };

/** What the pages of the test's own context asked for beyond this machine. */
export type Offsite = { urls: string[] };

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Says whether a URL stays on this machine; data:, blob: and about: never reach the network (spec 12.1). */
export function isLocalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (['data:', 'blob:', 'about:'].includes(parsed.protocol)) return true;
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return false;
  return LOOPBACK.has(parsed.hostname);
}

/** Runs in the page before its own scripts: the installed Home Screen app's view of itself (spec 12.6). */
function pretendStandalone(): void {
  const original = window.matchMedia.bind(window);
  window.matchMedia = (query: string): MediaQueryList => {
    if (query.replace(/\s+/g, '') !== '(display-mode:standalone)') return original(query);
    return Object.defineProperties(original('(min-width: 0px)'), {
      matches: { value: true },
      media: { value: query },
    });
  };
  Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true });
}

/** Records and refuses what the pages of a context ask for beyond this machine. */
async function guard(context: BrowserContext, { urls }: Offsite): Promise<void> {
  context.on('request', (request) => {
    if (!isLocalUrl(request.url())) urls.push(request.url());
  });
  await context.route(
    (url) => !isLocalUrl(url.href),
    (route) => route.abort('blockedbyclient'),
  );
  // WebSockets bypass request events and route(), so they need their own guard.
  await context.routeWebSocket(
    (url) => !isLocalUrl(url.href),
    async (socket) => {
      urls.push(socket.url());
      await socket.close();
    },
  );
}

/** Makes a context what the project says, with an answer for the one route that asks the internet. */
async function dress(context: BrowserContext, standalone: boolean): Promise<void> {
  if (standalone) await context.addInitScript(pretendStandalone);
  // "Nobody knows", as when that service is down. A route that a test adds itself comes before this one.
  await context.route(`**${PWNED_RANGE}`, (route) => route.fulfill({ json: { range: null } }));
}

/**
 * Pitchkin's test keeps the network on this machine (spec 12.1) in two halves:
 * - Blocked: the dead proxy in playwright.config.ts stops HTTP and HTTPS to any other machine, after
 *   a redirect too, from the test's own pages, from browser.newContext() and from the request
 *   fixture. A context or a browser that sets its own proxy is not covered.
 * - Recorded, which fails the test: only requests and WebSockets of the pages in the test's own
 *   context, and of the phones that account() and guest() open. A test that opens another context, or
 *   uses the request fixture, sees the blocked request as its own error.
 *
 * It also brings what makes people and groups (people.ts). Every test makes its own.
 */
export const test = base.extend<
  PitchkinOptions & { offsite: Offsite; people: People } & People,
  { nextInvite: () => Link }
>({
  standalone: [false, { option: true }],
  context: async ({ context, standalone }, use) => {
    await dress(context, standalone);
    await use(context);
  },
  offsite: [
    async ({ context }, use) => {
      const offsite: Offsite = { urls: [] };
      await guard(context, offsite);
      await use(offsite);
      expect(offsite.urls, 'requests that tried to leave this machine').toEqual([]);
    },
    { auto: true },
  ],
  nextInvite: [
    // Playwright wants a pattern here, also of a fixture that needs no other.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => use(handOut(TAKEN)),
    { scope: 'worker' },
  ],
  people: async ({ browser, standalone, offsite, nextInvite }, use) => {
    const contexts: BrowserContext[] = [];
    const open = async (): Promise<Phone> => {
      const context = await browser.newContext();
      contexts.push(context);
      await dress(context, standalone);
      await guard(context, offsite);
      return { context, page: await context.newPage() };
    };
    await use(makePeople(open, nextInvite));
    await Promise.all(contexts.map((context) => context.close()));
  },
  invite: ({ people }, use) => use(people.invite),
  account: ({ people }, use) => use(people.account),
  guest: ({ people }, use) => use(people.guest),
  group: ({ people }, use) => use(people.group),
  mailLink: ({ people }, use) => use(people.mailLink),
  api: ({ people }, use) => use(people.api),
  sendOps: ({ people }, use) => use(people.sendOps),
});

export { expect };
