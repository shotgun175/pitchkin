import {
  test as base,
  expect,
  type BrowserContext,
  type BrowserContextOptions,
} from '@playwright/test';
import { refuseLeftovers, withOffsiteProxy, type OffsiteProxy } from './offsite-proxy';
import { makePeople, PWNED_RANGE, type People, type Phone } from './people';
import { handOut, TAKEN, type Link } from './stack';
import { makeWorld, type Shared, type World } from './world';

/** Options a Playwright project can set for Pitchkin's fixtures. */
export type PitchkinOptions = { standalone: boolean };

/**
 * What a test asked for beyond this machine: the addresses that the guard on a page refused, and the hosts
 * that the proxy refused, for everything that the guard does not see.
 */
export type Offsite = { urls: string[]; hosts: string[] };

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
async function guard(context: BrowserContext, offsite: Offsite): Promise<void> {
  context.on('request', (request) => {
    if (!isLocalUrl(request.url())) offsite.urls.push(request.url());
  });
  await context.route(
    (url) => !isLocalUrl(url.href),
    (route) => route.abort('blockedbyclient'),
  );
  // WebSockets bypass request events and route(), so they need their own guard.
  await context.routeWebSocket(
    (url) => !isLocalUrl(url.href),
    async (socket) => {
      offsite.urls.push(socket.url());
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
 * Pitchkin's test keeps the network on this machine (spec 12.1). Every request that would leave it, from
 * any page, context, worker or redirect, is refused and fails the test:
 * - The guard on the test's own context, and on the phones of account() and guest(), refuses what their pages
 *   and web workers fetch, and the WebSockets of the pages, and records the full address.
 * - The proxy (offsite-proxy.ts) refuses and records the host of all the rest: browser.newContext(), the
 *   request fixture, service workers, the WebSockets of workers, and what a redirect leads to. Chromium
 *   shows the guard what a service worker fetches too, so there the address is recorded.
 * Not seen are WebRTC, which goes through no proxy, and WebTransport, which Chromium refuses behind a proxy
 * without a word; Pitchkin has neither. WebKit sends [::1] to the proxy in browser.newContext(), so there a
 * request to it fails the test although it stays here. What a page asks for while it closes is never sent in
 * Firefox, and nobody hears of it. A test that asks for another machine on purpose holds
 * `offsite` against what it expects and empties both lists.
 *
 * It also brings what makes people and groups (people.ts). Every test makes its own.
 */
export const test = base.extend<
  PitchkinOptions & {
    offsite: Offsite;
    open: (options?: BrowserContextOptions) => Promise<Phone>;
    people: People;
    worldIn: (options: BrowserContextOptions, opened: (context: BrowserContext) => void) => World;
  } & People,
  { nextInvite: () => Link; offsiteProxy: OffsiteProxy; shared: Shared }
>({
  standalone: [false, { option: true }],
  // Playwright wants a pattern here, also of a fixture that needs no other.
  // eslint-disable-next-line no-empty-pattern
  offsiteProxy: [({}, use) => withOffsiteProxy(use), { scope: 'worker' }],
  proxy: async ({ proxy, browserName, offsiteProxy }, use) => {
    // Chromium goes around a proxy for all of 127.0.0.0/8 and for link-local addresses, unless told not to.
    const all = browserName === 'chromium' ? '<-loopback>,' : '';
    await use({ server: offsiteProxy.url, bypass: `${all}${proxy?.bypass ?? ''}` });
  },
  context: async ({ context, standalone }, use) => {
    await dress(context, standalone);
    await use(context);
  },
  offsite: [
    async ({ context, offsiteProxy }, use) => {
      refuseLeftovers(offsiteProxy.hosts, 'before this test began');
      const offsite: Offsite = { urls: [], hosts: offsiteProxy.hosts };
      await guard(context, offsite);
      await use(offsite);
      // A page that is still open could ask after the check, and nobody would hear of it.
      await context.close();
      // Taken out, so that the next test does not hear of them again.
      const seen: Offsite = { urls: offsite.urls, hosts: offsiteProxy.hosts.splice(0) };
      // What the guard refuses from now on is for the next test, as what the proxy refuses.
      offsite.urls = offsiteProxy.hosts;
      expect(seen, 'requests that tried to leave this machine').toEqual({ urls: [], hosts: [] });
    },
    { auto: true },
  ],
  nextInvite: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => use(handOut(TAKEN)),
    { scope: 'worker' },
  ],
  open: async ({ browser, standalone, offsite }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (options) => {
      const context = await browser.newContext(options);
      contexts.push(context);
      await dress(context, standalone);
      await guard(context, offsite);
      return { context, page: await context.newPage() };
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
  people: ({ open, nextInvite }, use) => use(makePeople(open, nextInvite)),
  // What the screens of the inventory have in common (world.ts).
  // eslint-disable-next-line no-empty-pattern
  shared: [async ({}, use) => use({}), { scope: 'worker' }],
  worldIn: ({ open, nextInvite, shared }, use) =>
    use((options, opened) =>
      makeWorld(
        async () => {
          const phone = await open(options);
          opened(phone.context);
          return phone;
        },
        nextInvite,
        shared,
      ),
    ),
  invite: ({ people }, use) => use(people.invite),
  account: ({ people }, use) => use(people.account),
  guest: ({ people }, use) => use(people.guest),
  join: ({ people }, use) => use(people.join),
  signIn: ({ people }, use) => use(people.signIn),
  group: ({ people }, use) => use(people.group),
  mailLink: ({ people }, use) => use(people.mailLink),
  api: ({ people }, use) => use(people.api),
  sendOps: ({ people }, use) => use(people.sendOps),
});

export { expect };
