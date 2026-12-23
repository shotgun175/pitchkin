import { test as base, expect } from '@playwright/test';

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

/**
 * Pitchkin's test keeps the network on this machine (spec 12.1) in two halves:
 * - Blocked: the dead proxy in playwright.config.ts stops HTTP and HTTPS to any other machine, after
 *   a redirect too, from the test's own pages, from browser.newContext() and from the request
 *   fixture. A context or a browser that sets its own proxy is not covered.
 * - Recorded, which fails the test: only requests and WebSockets of the pages in the test's own
 *   context. A test that opens another context, or uses the request fixture, sees the blocked
 *   request as its own error.
 */
export const test = base.extend<PitchkinOptions & { offsite: Offsite }>({
  standalone: [false, { option: true }],
  context: async ({ context, standalone }, use) => {
    if (standalone) await context.addInitScript(pretendStandalone);
    await use(context);
  },
  offsite: [
    async ({ context }, use) => {
      const offsite: Offsite = { urls: [] };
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
      await use(offsite);
      expect(offsite.urls, 'requests that tried to leave this machine').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
