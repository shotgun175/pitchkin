import { expect, test } from '../fixtures';
import { ORIGIN } from '../people';
import type { Screen } from '../screens';
import { languageProblems, openScreen, problemsOf, tapProblems } from '../sweep';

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
    await page.route(`${ORIGIN}/faulty`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
    );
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
  const swept = await openScreen(FAULTY, worldIn, 'en-US');
  expect(Object.keys(await problemsOf(swept, project(), []))).toEqual(FOUND[project()]);
});

test('the sweep finds nothing in a page without a fault', async ({ worldIn }) => {
  const good = screen('<p style="padding: 60px 9px">[H\u00e9llo~~]</p><button>[G\u00f6~]</button>');
  const swept = await openScreen(good, worldIn, 'en-US');
  expect(await problemsOf(swept, project(), [])).toEqual({});
  expect(await languageProblems(swept)).toEqual({});
  if (isPhone()) expect(await tapProblems(swept)).toEqual({});
});

test('the sweep finds what is wrong only with other letters or in the dark', async ({
  worldIn,
}) => {
  test.skip(!isPhone(), 'the two projects that make all of these checks');
  const line = (more: string): string =>
    `<p style="overflow: hidden; white-space: nowrap; ${more}">Hello</p>`;
  const some = screen(
    `${line('width: 60px; font-size: 1rem')}${line('width: 43px')}<p class="dark">Hello</p>`,
  );
  const swept = await openScreen(some, worldIn, 'en-US');
  expect(Object.keys(await problemsOf(swept, project(), []))).toEqual([
    'texts that are cut off, with letters twice as large',
    'texts that are cut off, with more space in the text',
    'what axe finds in the dark theme',
  ]);
  expect(await problemsOf(swept, 'iphone-webkit', ['color-contrast'])).not.toHaveProperty(
    'what axe finds in the dark theme',
  );
});

test('the made-up language and the tap tell of their faults', async ({ worldIn }) => {
  test.skip(!isPhone(), 'the two projects that tap');
  expect(Object.keys(await languageProblems(await openScreen(FAULTY, worldIn, 'en-XA')))).toEqual([
    ...layout('with longer texts'),
    'texts in plain English',
    ...PAGE,
  ]);
  const moving = `addEventListener('click', () => document.body.animate({ opacity: 0 }, 9_000))`;
  const swept = await openScreen(screen('<button>Go</button>', 'Pitchkin', moving), worldIn, 'en');
  expect(Object.keys(await tapProblems(swept))).toEqual(['what moves after a tap']);
});
