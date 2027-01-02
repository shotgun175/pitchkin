import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { expect } from './patient';
import { ROOT } from './stack';

/** What the build of the app makes the texts with. It is code of the app, which has a project of its own. */
type Plugin = {
  readMessages(folder: string): Record<string, string>;
  buildCatalogs(
    files: Record<string, string>,
    withPseudo: boolean,
  ): { catalogs: Record<string, Record<string, unknown>> };
};
const I18N = join(ROOT, 'apps/web/src/lib/i18n');
const { buildCatalogs, readMessages } = (await import(
  pathToFileURL(join(I18N, 'catalog-plugin.ts')).href
)) as Plugin;
const { catalogs } = buildCatalogs(readMessages(join(I18N, 'messages')), true);

/** Gives a text of the app in every language of a test build, the made-up one among them. */
function textsOf(key: string): string[] {
  return Object.entries(catalogs).map(([language, catalog]) => {
    const text = catalog[key];
    if (typeof text !== 'string') throw new Error(`${key} is no plain text in ${language}`);
    return text;
  });
}

/** The titles of the error screen. */
const ERRORS = ['error.nothing', 'error.old', 'error.title'].flatMap(textsOf);

/**
 * Waits for the heading of a screen, whatever the language.
 *
 * @param page The page.
 * @param key The key of its text, which tells this screen from the others.
 */
export async function heading(page: Page, key: string): Promise<void> {
  const exact = textsOf(key).map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  await expect(page.locator('main h1')).toHaveText(new RegExp(`^(?:${exact.join('|')})$`));
}

/** Finds what the error screen says when the page shows it. */
export async function errorOn(page: Page): Promise<string | null> {
  const shown = await page.locator('main h1').allTextContents();
  return shown.map((text) => text.trim()).find((text) => ERRORS.includes(text)) ?? null;
}
