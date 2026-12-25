import { join } from 'node:path';
import { A11Y_EXCEPTIONS } from '../a11y-exceptions';
import { test } from '../fixtures';
import { wantedScreens } from '../screens';
import {
  expectNone,
  languageProblems,
  openScreen,
  problemsOf,
  tapProblems,
  THEMES,
  type Swept,
} from '../sweep';

// Holds every screen to the checks of sweep.ts, which problemsOf() chooses for each project. Every problem of
// a screen is reported, not only the first one. sweep-problems.spec.ts holds the checks themselves.

const PICTURES = join(import.meta.dirname, '..', '__screenshots__');

const project = (): string => test.info().project.name;

// One test makes many checks, and the first of them also the people.
test.setTimeout(60_000);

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

for (const screen of wantedScreens(process.env)) {
  const { id } = screen;
  const allowed = A11Y_EXCEPTIONS.filter((one) => one.screen === id).map(({ rule }) => rule);

  test(`the screen ${id}`, async ({ worldIn }) => {
    test.skip(project() === 'iphone-standalone' && screen.core !== true, 'only the core screens');
    const swept = await openScreen(screen, worldIn, 'en-US');
    expectNone(await problemsOf(swept, project(), allowed));
    if (project() === 'iphone-webkit') await takePictures(swept, id, 'en');
    // The tap may lead to another screen, so it comes last.
    if (['iphone-webkit', 'android-chromium'].includes(project()))
      expectNone(await tapProblems(swept, screen));
  });

  test(`the screen ${id} in the made-up language`, async ({ worldIn }) => {
    test.skip(project() !== 'iphone-webkit', 'one project is enough');
    const swept = await openScreen(screen, worldIn, 'en-XA');
    expectNone(await languageProblems(swept));
    await takePictures(swept, id, 'en-XA');
  });
}
