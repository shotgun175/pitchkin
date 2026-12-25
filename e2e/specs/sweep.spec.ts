import { join } from 'node:path';
import type { BrowserContext, BrowserContextOptions, JSHandle, Page } from '@playwright/test';
import { A11Y_EXCEPTIONS } from '../a11y-exceptions';
import { listen } from '../console';
import { expect, test } from '../fixtures';
import { axeProblems, checksIn, tabProblems, type Checks } from '../page-checks';
import { wantedScreens, type Screen } from '../screens';
import type { World } from '../world';

// The checks that every screen has to pass (spec 12.6). To open a screen takes longer than to look at it, so
// one page serves for as many checks as it can. playwright.config.ts says which projects take part. Every
// problem of a screen is reported, not only the first one.

const PICTURES = join(import.meta.dirname, '..', '__screenshots__');
const THEMES = ['light', 'dark'] as const;
/** What the notch and the home bar of an iPhone cover, in px. */
const STRIPS = { top: 59, bottom: 34 };
/** The space between lines, letters, words and paragraphs that a person may ask for (WCAG 1.4.12). */
const SPACING = `
  * { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
  p { margin-block-end: 2em !important; }`;

type Swept = { page: Page; checks: JSHandle<Checks>; faults: string[] };
type WorldIn = (options: BrowserContextOptions, opened: (context: BrowserContext) => void) => World;

const project = (): string => test.info().project.name;
const expectNone = (found: readonly string[], what: string): void =>
  expect.soft(found, what).toEqual([]);

/** Opens a screen on a phone that asks for less movement, so that no check has to wait for something to rest. */
async function openScreen(screen: Screen, worldIn: WorldIn, locale: string): Promise<Swept> {
  const faults: string[] = [];
  const world = worldIn({ locale, reducedMotion: 'reduce', colorScheme: 'light' }, (context) =>
    listen(context, faults),
  );
  const page = await screen.open(world);
  await page.evaluate(() => document.fonts.ready);
  await expect.soft(page).toHaveTitle('Pitchkin');
  return { page, checks: await checksIn(page), faults };
}

/** Holds the page to the width of the phone, and every text to its place. */
async function expectLayout({ checks }: Swept, how: string): Promise<void> {
  const width = test.info().project.use.viewport?.width;
  const seen = await checks.evaluate((all) => ({ widths: all.widths(), cut: all.cutTexts() }));
  expect
    .soft(seen.widths, `the width of the page, ${how}`)
    .toEqual({ inner: width, scroll: width });
  expectNone(seen.cut, `texts that are cut off, ${how}`);
}

/** Checks the layout as it is, with letters twice as large, and with more space between them. */
async function expectAllLayouts(swept: Swept): Promise<void> {
  const { page, checks } = swept;
  await expectLayout(swept, 'as it opens');
  expectNone(await checks.evaluate((all) => all.smallTargets()), 'controls under 44 by 44 px');

  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  await expectLayout(swept, 'with letters twice as large');
  await page.evaluate((rules) => {
    document.documentElement.style.fontSize = '';
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rules);
    document.adoptedStyleSheets.push(sheet);
  }, SPACING);
  await expectLayout(swept, 'with more space in the text');
  await page.evaluate(() => void document.adoptedStyleSheets.pop());
}

/** Checks each theme with axe. */
async function expectAccess({ page }: Swept, id: string): Promise<void> {
  const allowed = A11Y_EXCEPTIONS.filter(({ screen }) => screen === id).map(({ rule }) => rule);
  for (const colorScheme of THEMES) {
    await page.emulateMedia({ colorScheme });
    expectNone(await axeProblems(page, allowed), `what axe finds in the ${colorScheme} theme`);
  }
}

/**
 * Takes the pictures that people look at. A long page gets a window that shows all of it: in a picture of the
 * whole page taken from a small window, the bar of the tabs would lie across the middle.
 */
async function takePictures({ page, checks }: Swept, id: string, language: string): Promise<void> {
  const window = page.viewportSize();
  if (window === null) throw new Error('the project has no size');
  await page.setViewportSize({
    ...window,
    height: await checks.evaluate((all) => all.wholeHeight()),
  });
  for (const colorScheme of THEMES) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(PICTURES, `${id}.${colorScheme}.${language}.png`) });
  }
  await page.setViewportSize(window);
}

/** Taps the first link or button, which nothing may answer with a movement. */
async function expectStillness({ checks }: Swept): Promise<void> {
  await (await checks.evaluateHandle((all) => all.toTap())).asElement()?.tap();
  const moving = await checks
    .evaluate((all) => all.movement())
    .catch((error: Error) => {
      // The tap loaded another page, and nothing of this one is there to move.
      if (error.message.includes('Execution context was destroyed')) return [];
      throw error;
    });
  expectNone(moving, 'what moves after a tap');
}

/** Fails when a page of this phone had an error so far, or did what the content policy forbids. */
async function expectNoFaults({ page, faults }: Swept): Promise<void> {
  // static/tt.js counts what the policy refuses.
  const refused = await page.evaluate(() => (window as { __pkCsp?: object }).__pkCsp);
  expect.soft(refused, 'what the content policy refused').toEqual({});
  expectNone(faults, 'errors in the console');
}

for (const screen of wantedScreens(process.env)) {
  const { id } = screen;

  test(`the screen ${id}`, async ({ worldIn }) => {
    test.skip(screen.isOffline === true, 'the browser writes a line about each request that fails');
    test.skip(project() === 'iphone-standalone' && screen.core !== true, 'only the core screens');
    const swept = await openScreen(screen, worldIn, 'en-US');
    const { page, checks } = swept;

    if (project() === 'desktop-keyboard') {
      expectNone(await tabProblems(page, checks), 'what goes wrong with Tab');
    } else if (project() === 'iphone-standalone') {
      await page.evaluate(({ top, bottom }) => {
        document.documentElement.style.setProperty('--sai-top', `${top}px`);
        document.documentElement.style.setProperty('--sai-bottom', `${bottom}px`);
      }, STRIPS);
      await expectLayout(swept, 'below a notch');
      expectNone(await checks.evaluate((all, at) => all.covered(at), STRIPS), 'what is covered');
    } else {
      await expectAllLayouts(swept);
      if (project() !== 'reflow-320') await expectAccess(swept, id);
    }
    await expectNoFaults(swept);
    if (project() === 'iphone-webkit') await takePictures(swept, id, 'en');
    // The tap may lead to another screen, so it comes last.
    if (['iphone-webkit', 'android-chromium'].includes(project())) await expectStillness(swept);
  });

  test(`the screen ${id} in the made-up language`, async ({ worldIn }) => {
    test.skip(screen.isOffline === true, 'the browser writes a line about each request that fails');
    test.skip(project() !== 'iphone-webkit', 'one project is enough');
    const swept = await openScreen(screen, worldIn, 'en-XA');
    // Its texts are longer, as they are in many languages.
    await expectLayout(swept, 'with longer texts');
    expectNone(await swept.checks.evaluate((all) => all.untranslated()), 'texts in plain English');
    await expectNoFaults(swept);
    await takePictures(swept, id, 'en-XA');
  });
}
