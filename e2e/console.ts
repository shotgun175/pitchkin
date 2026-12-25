import type { BrowserContext, ConsoleMessage } from '@playwright/test';
import { ORIGIN } from './people';

/**
 * Says whether a message of the console means that something is wrong. The browser itself writes an error for
 * each answer that refuses something, and every start of a phone that is not signed in gets a 401.
 */
export function isFault(message: Pick<ConsoleMessage, 'type' | 'text' | 'location'>): boolean {
  if (message.type() !== 'error') return false;
  const isRefusal = /\bstatus of 4\d\d\b/.test(message.text());
  return !(isRefusal && message.location().url.startsWith(`${ORIGIN}/api/`));
}

/** Adds to a list what goes wrong in the pages of a context from now on, also errors that nobody caught. */
export function listen(context: BrowserContext, faults: string[]): void {
  context.on('console', (message) => {
    if (isFault(message)) faults.push(message.text());
  });
  context.on('weberror', (error) => faults.push(String(error.error())));
}
