import type { BrowserContext, ConsoleMessage } from '@playwright/test';
import { ORIGIN } from './people';

/** What Chromium and WebKit write when a request is made without a network. */
const UNSENT = [
  'Failed to load resource: net::ERR_INTERNET_DISCONNECTED',
  'Failed to load resource: WebKit encountered an internal error',
];

/**
 * Says whether a message of the console means that something is wrong. The browser itself writes an error for
 * each answer that refuses something, and every start of a phone that is not signed in gets a 401.
 *
 * @param message The message.
 * @param isOffline Whether the phone has no network on purpose, so that the browser says so of the API too.
 */
export function isFault(
  message: Pick<ConsoleMessage, 'type' | 'text' | 'location'>,
  isOffline: boolean,
): boolean {
  if (message.type() !== 'error') return false;
  if (!message.location().url.startsWith(`${ORIGIN}/api/`)) return true;
  const isRefusal = /\bstatus of 4\d\d\b/.test(message.text());
  return !isRefusal && !(isOffline && UNSENT.includes(message.text()));
}

/** Adds to a list what goes wrong in the pages of a context from now on, also errors that nobody caught. */
export function listen(context: BrowserContext, faults: string[], isOffline: boolean): void {
  context.on('console', (message) => {
    if (isFault(message, isOffline)) faults.push(message.text());
  });
  context.on('weberror', (error) => faults.push(String(error.error())));
}
