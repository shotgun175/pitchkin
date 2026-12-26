import { expect, type BrowserContext, type BrowserContextOptions } from '@playwright/test';
import type { JSHandle, Page } from '@playwright/test';
import { listen } from './console';
import { axeProblems, checksIn, tabProblems, type Checks } from './page-checks';
import type { Screen } from './screens';
import { errorOn } from './texts';
import type { World } from './world';

// The checks that every screen has to pass (spec 12.6). To open a screen takes longer than to look at it, so
// one page serves for as many checks as it can.

export const THEMES = ['light', 'dark'] as const;
/** What the notch and the home bar of an iPhone cover, in px. */
const STRIPS = { top: 59, bottom: 34 };
/** The space between lines, letters, words and paragraphs that a person may ask for (WCAG 1.4.12). */
const SPACING = `
  * { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
  p { margin-block-end: 2em !important; }`;

export type Swept = { page: Page; checks: JSHandle<Checks>; faults: string[] };
/** What is wrong with a screen, by the check that found it. Nothing is wrong when it is empty. */
export type Problems = Record<string, readonly string[]>;
type WorldIn = (options: BrowserContextOptions, opened: (context: BrowserContext) => void) => World;

const only = (all: Problems): Problems =>
  Object.fromEntries(Object.entries(all).filter(([, found]) => found.length > 0));

/** Opens a screen on a phone that asks for less movement, so that no check has to wait for something to rest. */
export async function openScreen(screen: Screen, worldIn: WorldIn, locale: string): Promise<Swept> {
  const faults: string[] = [];
  const world = worldIn({ locale, reducedMotion: 'reduce', colorScheme: 'light' }, (context) =>
    listen(context, faults, screen.isOffline === true),
  );
  const page = await screen.open(world);
  // The app keeps the error itself out of the console, and the screen for it passes every check.
  const error = screen.id === 'error' ? null : await errorOn(page);
  if (error !== null)
    throw new Error(`the screen ${screen.id} shows the error screen: ${JSON.stringify(error)}`);
  await page.evaluate(() => document.fonts.ready);
  return { page, checks: await checksIn(page), faults };
}

/** Holds the page to the width of the phone, and every text and control to its place. */
async function layoutProblems({ page, checks }: Swept, how: string): Promise<Problems> {
  const width = page.viewportSize()?.width;
  const seen = await checks.evaluate((all) => ({
    ...{ widths: all.widths(), texts: all.cutTexts(), controls: all.cutControls() },
  }));
  const { inner, scroll } = seen.widths;
  const isWide = inner !== width || scroll !== width;
  return {
    [`the width of the page, ${how}`]: isWide ? [`${scroll} px in a window of ${inner} px`] : [],
    [`texts that are cut off, ${how}`]: seen.texts,
    [`controls that are cut off, ${how}`]: seen.controls,
  };
}

/** Checks the layout as it is, with letters twice as large, and with more space between them. */
async function allLayoutProblems(swept: Swept): Promise<Problems> {
  const { page, checks } = swept;
  const asItOpens = await layoutProblems(swept, 'as it opens');
  const small = await checks.evaluate((all) => all.smallTargets());

  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  const large = await layoutProblems(swept, 'with letters twice as large');
  await page.evaluate((rules) => {
    document.documentElement.style.fontSize = '';
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rules);
    document.adoptedStyleSheets.push(sheet);
  }, SPACING);
  const spaced = await layoutProblems(swept, 'with more space in the text');
  await page.evaluate(() => void document.adoptedStyleSheets.pop());
  return { ...asItOpens, 'controls under 44 by 44 px': small, ...large, ...spaced };
}

/** Checks each theme with axe. */
async function accessProblems({ page }: Swept, allowed: readonly string[]): Promise<Problems> {
  const problems: Problems = {};
  for (const colorScheme of THEMES) {
    await page.emulateMedia({ colorScheme });
    problems[`what axe finds in the ${colorScheme} theme`] = await axeProblems(page, allowed);
  }
  return problems;
}

/** Looks below a notch and above a home bar, which only the variables of the app know of here. */
async function stripProblems(swept: Swept): Promise<Problems> {
  await swept.page.evaluate(({ top, bottom }) => {
    document.documentElement.style.setProperty('--sai-top', `${top}px`);
    document.documentElement.style.setProperty('--sai-bottom', `${bottom}px`);
  }, STRIPS);
  return {
    ...(await layoutProblems(swept, 'below a notch')),
    'what is covered': await swept.checks.evaluate((all, at) => all.covered(at), STRIPS),
  };
}

/** Finds the title, the errors of this phone so far, and what the content policy refused. */
async function pageProblems({ page, faults }: Swept): Promise<Problems> {
  const title = await page.title();
  // static/tt.js counts what the policy refuses.
  const refused = await page.evaluate(
    () => (window as { __pkCsp?: Record<string, number> }).__pkCsp ?? { 'nobody counts': 1 },
  );
  return {
    'the title': title === 'Pitchkin' ? [] : [title],
    'what the content policy refused': Object.keys(refused),
    'errors in the console': [...faults],
  };
}

/**
 * Looks for everything that is wrong with a screen in the way that a project looks.
 *
 * @param swept The open screen.
 * @param project The name of the project.
 * @param allowed The rules of axe that the screen need not keep.
 * @returns What each check found; checks without a finding are not in it.
 */
export async function problemsOf(
  swept: Swept,
  project: string,
  allowed: readonly string[],
): Promise<Problems> {
  const { page, checks } = swept;
  const look = async (): Promise<Problems> => {
    if (project === 'desktop-keyboard')
      return { 'what goes wrong with Tab': await tabProblems(page, checks) };
    if (project === 'iphone-standalone') return stripProblems(swept);
    const layout = await allLayoutProblems(swept);
    return project === 'reflow-320'
      ? layout
      : { ...layout, ...(await accessProblems(swept, allowed)) };
  };
  return only({ ...(await look()), ...(await pageProblems(swept)) });
}

/** Looks for what is wrong with a screen in the made-up language, whose texts are longer. */
export async function languageProblems(swept: Swept): Promise<Problems> {
  return only({
    ...(await layoutProblems(swept, 'with longer texts')),
    'texts in plain English': await swept.checks.evaluate((all) => all.untranslated()),
    ...(await pageProblems(swept)),
  });
}

/**
 * Taps the first link or button, which nothing may answer with a movement. A link leads nowhere here. When
 * something else loads a new page, nobody can look for movement any more, and that is a problem too.
 *
 * @param swept The open screen, which the tap may change.
 * @param screen What the list says of it. When its first control loads a new page, the next one is tapped.
 * @returns What moved.
 */
export async function tapProblems(
  { page, checks }: Swept,
  { loadsAnew }: Screen,
): Promise<Problems> {
  const what = 'what moves after a tap';
  const control = (
    await checks.evaluateHandle((all, at) => all.toTap(at), loadsAnew === undefined ? 0 : 1)
  ).asElement();
  if (control === null) return only({ [what]: await checks.evaluate((all) => all.movement()) });
  const name = await checks.evaluate((all, element) => all.nameOf(element), control);
  let isLeft = false;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) isLeft = true;
  });
  try {
    await control.tap();
    return only({ [what]: await checks.evaluate((all) => all.movement()) });
  } catch (error) {
    // The checks went away with the page that they were in.
    if (!isLeft) throw error;
    return {
      [what]: [`${name} loads a new page. If it is meant to, say so with loadsAnew in screens.ts`],
    };
  }
}

/** Fails with everything that is wrong, and lets the test go on. */
export const expectNone = (problems: Problems): void => expect.soft(problems).toEqual({});
