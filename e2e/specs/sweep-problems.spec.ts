import { expect, test } from '../fixtures';
import type { Screen } from '../screens';
import { languageProblems, openScreen, problemsOf, tapProblems, type Problems } from '../sweep';

// page-checks.spec.ts holds what each check finds. Here the sweep gets pages with a fault for every check, so
// that a check it no longer makes is missing in what it says.

/** A page that a test writes itself, instead of a screen of the app. */
const screen = (body: string, title = 'Pitchkin', script = ''): Screen => ({
  id: 'faulty',
  route: '/',
  open: async (w) => {
    const page = await w.visitor();
    const html = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width">
      <title>${title}</title><style>
        body { margin: 0; font: 16px/1.5 sans-serif; }
        main { padding: 8px; }
        button { box-sizing: border-box; width: 200px; height: 44px; }
        :focus-visible { outline: 3px solid blue; outline-offset: 2px; }
        .dark { color: #333; background: #fff; }
        @keyframes away { to { opacity: 0; } }
        @media (prefers-reduced-motion: no-preference) { main { animation: away 9s; } }
        @media (prefers-color-scheme: dark) { .dark { background: #222; } }
      </style><script>window.__pkCsp = {}; ${script}</script><body><main>${body}</main>`;
    await page.route(/\/(?:faulty|other)$/, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
    );
    await page.route(/\/slow$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.fulfill({ contentType: 'text/html', body: html });
    });
    await page.goto('/faulty');
    return page;
  },
});

const layout = (how: string): string[] => [
  `the width of the page, ${how}`,
  `texts that are cut off, ${how}`,
  `controls that are cut off, ${how}`,
];
const PAGE = ['the title', 'what the content policy refused', 'errors in the console'];
const LAYOUTS = [
  ...layout('as it opens'),
  'controls under 44 by 44 px',
  ...layout('with letters twice as large'),
  ...layout('with more space in the text'),
];
const FOUND: Record<string, string[]> = {
  'iphone-webkit': [
    ...LAYOUTS,
    'what axe finds in the light theme',
    'what axe finds in the dark theme',
    ...PAGE,
  ],
  'iphone-standalone': [...layout('below a notch'), 'what is covered', ...PAGE],
  'reflow-320': [...LAYOUTS, ...PAGE],
  'desktop-keyboard': ['what goes wrong with Tab', ...PAGE],
};
FOUND['android-chromium'] = FOUND['iphone-webkit'] ?? [];

const project = (): string => test.info().project.name;
const isPhone = (): boolean => ['iphone-webkit', 'android-chromium'].includes(project());

const FAULTY = screen(
  `<p style="width: 1500px; text-align: end">Hello</p>
    <button style="width: 1500px; height: 40px; outline: none"></button>`,
  'Somebody owes Kim',
  `window.__pkCsp = { 'img-src': 1 }; console.error('This went wrong')`,
);

test('every check of the sweep tells of its fault', async ({ worldIn }) => {
  const swept = await openScreen(FAULTY, worldIn, 'en-GB');
  expect(await swept.page.evaluate(() => navigator.language)).toBe('en-GB');
  expect(Object.keys(await problemsOf(swept, project(), []))).toEqual(FOUND[project()]);
});

test('the sweep finds nothing in a page without a fault', async ({ worldIn }) => {
  // Its lines go on under a bar at the lower end, as they do on the screens with the tabs.
  const good = screen(`<style>
      main { padding: calc(8px + var(--sai-top, 0px)) 8px calc(80px + var(--sai-bottom, 0px)); }
      nav { position: fixed; inset: auto 0 0; background: white; height: 80px; padding-bottom: var(--sai-bottom); }
    </style><button>[G\u00f6~]</button>${'<div>[H\u00e9llo~~]</div>'.repeat(60)}<nav>[T\u00e5b\u0161~]</nav>`);
  const swept = await openScreen(good, worldIn, 'en-US');
  expect(await problemsOf(swept, project(), [])).toEqual({});
  expect(await languageProblems(swept)).toEqual({});
  if (isPhone()) expect(await tapProblems(swept, good)).toEqual({});
});

test('the sweep finds what is wrong only with other letters or in the dark', async ({
  worldIn,
}) => {
  test.skip(!isPhone(), 'the two projects that make all of these checks');
  const line = (words: string, more: string): string =>
    `<p style="overflow: hidden; white-space: nowrap; ${more}">${words}</p>`;
  const some = screen(
    `${line('Large', 'width: 60px; font-size: 1rem')}${line('Hello', 'width: 43px')}
      <p class="dark">Hello</p>`,
  );
  const swept = await openScreen(some, worldIn, 'en-US');
  expect(await problemsOf(swept, project(), [])).toEqual({
    'texts that are cut off, with letters twice as large': [expect.stringContaining('Large')],
    'texts that are cut off, with more space in the text': [expect.stringContaining('Hello')],
    'what axe finds in the dark theme': [expect.stringContaining('.dark')],
  });
  // Nothing of that stays behind.
  expect(Object.keys(await languageProblems(swept))).toEqual(['texts in plain English']);
  expect(await problemsOf(swept, 'iphone-webkit', ['color-contrast'])).not.toHaveProperty(
    'what axe finds in the dark theme',
  );
});

test('only a screen without a network is forgiven that the API was not reached', async ({
  worldIn,
}) => {
  const { open, ...rest } = screen('<p>Hello</p>');
  const offline: Screen = {
    ...rest,
    open: async (w) => {
      const page = await open(w);
      await page.context().setOffline(true);
      const said = page.waitForEvent('console');
      await page.evaluate(() => fetch('/api/sync').catch(() => null));
      await said;
      return page;
    },
  };
  const problems = async (one: Screen): Promise<string[]> =>
    Object.keys(await problemsOf(await openScreen(one, worldIn, 'en-US'), project(), []));
  expect(await problems(offline)).toContain('errors in the console');
  expect(await problems({ ...offline, isOffline: true })).not.toContain('errors in the console');
});

test('the made-up language and the tap tell of their faults', async ({ worldIn }) => {
  test.skip(!isPhone(), 'the two projects that tap');
  expect(Object.keys(await languageProblems(await openScreen(FAULTY, worldIn, 'en-XA')))).toEqual([
    ...layout('with longer texts'),
    'texts in plain English',
    ...PAGE,
  ]);
  const moving = `addEventListener('click', () => document.body.animate({ opacity: 0 }, 9_000))`;
  const go = screen('<button>Go</button>', 'Pitchkin', moving);
  expect(await tapProblems(await openScreen(go, worldIn, 'en'), go)).toEqual({
    'what moves after a tap': ['the page moves'],
  });
});

test('the tap stays on the page, or says that it did not', async ({ worldIn }) => {
  test.skip(!isPhone(), 'the two projects that tap');
  const tap = async (one: Screen): Promise<[Problems, string]> => {
    const swept = await openScreen(one, worldIn, 'en');
    return [await tapProblems(swept, one), new URL(swept.page.url()).pathname];
  };
  // The router of the app goes where a link leads, unless somebody has held the tap back already.
  const router = `document.addEventListener('click', (event) => {
    if (event.target.closest('a') && !event.defaultPrevented) location.href = '/other';
  })`;
  const link = screen('<a href="/other">Go</a>', 'Pitchkin', router);
  expect(await tap(link)).toEqual([{}, '/faulty']);

  const load = '<button onclick="location.href = \'/other\'">Again</button>';
  const [problems] = await tap(screen(load));
  expect(problems).toEqual({
    'what moves after a tap': [expect.stringContaining('button "Again" loads a new page')],
  });
  // Also when the new page takes its time.
  const slow = '<button onclick="location.href = \'/slow\'">Again</button>';
  expect((await tap(screen(slow)))[0]).toEqual(problems);
  const loadsAnew = 'it is a test';
  const moving = `addEventListener('load', () => document.body.animate({ opacity: 0 }, 9_000))`;
  expect(await tap({ ...screen(load, 'Pitchkin', moving), loadsAnew })).toEqual([
    { 'what moves after a tap': ['the page moves'] },
    '/faulty',
  ]);
  expect(await tap({ ...screen(load), loadsAnew })).toEqual([{}, '/faulty']);
  // The next control is tapped instead.
  const next = `<button onclick="document.body.animate({ opacity: 0 }, 9_000)">Move</button>`;
  expect(await tap({ ...screen(load + next), loadsAnew })).toEqual([
    { 'what moves after a tap': ['the page moves'] },
    '/faulty',
  ]);
});

test('the error screen passes for no other screen, in any language', async ({ worldIn }) => {
  const nowhere = (id: string): Screen => ({
    id,
    route: '/',
    open: async (w) => {
      const page = await w.visitor();
      await page.goto('/nowhere');
      await expect(page.locator('main h1')).toBeVisible();
      return page;
    },
  });
  for (const locale of ['en-US', 'en-XA']) {
    await expect(openScreen(nowhere('privacy'), worldIn, locale)).rejects.toThrow(
      'the screen privacy shows the error screen',
    );
    await openScreen(nowhere('error'), worldIn, locale);
  }
});
