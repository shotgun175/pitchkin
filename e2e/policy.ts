import type { BrowserContext, Page } from '@playwright/test';
import { ORIGIN } from './people';

/** What counts of the console. Chromium also gives notes, such as one about where the focus is. */
const LOUD = ['error', 'warning'];

/**
 * Collects the errors and the warnings of the pages of a context from now on. A warning counts too, because
 * that is all that Firefox has for a directive and Chromium for a feature that it does not know. Left out is
 * what a browser writes when the API refuses something: a phone that is not signed in gets a 401 at every start.
 */
export function hear(context: BrowserContext): string[] {
  const said: string[] = [];
  context.on('console', (message) => {
    const isRefusal =
      message.location().url.startsWith(`${ORIGIN}/api/`) &&
      /\bstatus of 4\d\d\b/.test(message.text());
    if (LOUD.includes(message.type()) && !isRefusal) said.push(message.text());
  });
  context.on('weberror', (error) => said.push(String(error.error())));
  return said;
}

/** What the content policy refused, by directive, as static/tt.js counts it; null when nobody counts. */
export const refusedIn = (page: Page): Promise<Record<string, number> | null> =>
  page.evaluate(() => (window as { __pkCsp?: Record<string, number> }).__pkCsp ?? null);
