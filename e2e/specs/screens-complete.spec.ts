import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { A11Y_EXCEPTIONS } from '../a11y-exceptions';
import { expect, test } from '../fixtures';
import { inScope, SCREENS, wantedScreens, type Screen } from '../screens';
import { ROOT } from '../stack';

test.skip(
  () => test.info().project.name !== 'iphone-webkit',
  'the list is the same for every project',
);

/** The routes that have a page, as SvelteKit names them. */
const routes = readdirSync(join(ROOT, 'apps/web/src/routes'), { recursive: true, encoding: 'utf8' })
  .map((file) => `/${file.replaceAll('\\', '/')}`)
  .filter((file) => /\/\+page(?:@[^/]*)?\.svelte$/.test(file))
  .map((file) => file.slice(0, file.lastIndexOf('/')) || '/');

test('every page of the app is in the list of screens, and every screen has a page', () => {
  expect(routes).toContain('/');
  const listed = new Set(SCREENS.map(({ route }) => route));
  expect(
    routes.filter((route) => !listed.has(route)),
    'pages without a screen in e2e/screens.ts',
  ).toEqual([]);
  // A route with a mistake in it would never be found when a pull request touches the page.
  expect(
    [...listed].filter((route) => !routes.includes(route)),
    'screens in e2e/screens.ts without a page',
  ).toEqual([]);
});

// Once every screen is there, this also holds the list of their ids and which of them are the core ones.
test('every screen has an id of its own, which is good for the name of a file', () => {
  const ids = SCREENS.map(({ id }) => id);
  expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
  expect(ids.filter((id) => !/^[a-z]+(?:-[a-z]+)*$/.test(id))).toEqual([]);
});

test('every exception names a screen, a reason and a day', () => {
  const ids = SCREENS.map(({ id }) => id);
  for (const { screen, reason, added } of A11Y_EXCEPTIONS) {
    expect(ids).toContain(screen);
    expect(reason).not.toBe('');
    expect(added).toMatch(/^\d{4}-\d\d-\d\d$/);
  }
});

test('a screen whose first control loads a new page says why', () => {
  for (const { id, loadsAnew } of SCREENS) expect(loadsAnew?.trim(), id).not.toBe('');
});

test.describe('what a run sweeps', () => {
  const screen = (id: string, route: string, core?: true): Screen => ({
    ...{ id, route },
    ...(core === undefined ? {} : { core }),
    open: () => Promise.reject(new Error('nobody opens it')),
  });
  const all = [
    screen('welcome', '/', true),
    screen('floor', '/'),
    screen('group', '/g/[id]', true),
    screen('group-refused', '/g/[id]'),
    screen('settings', '/g/[id]/settings'),
    screen('about', '/you/about'),
    screen('youth', '/youth'),
  ];
  const ids = (some: readonly Screen[]): string[] => some.map(({ id }) => id);
  const file = (path: string): string => `apps/web/src/routes/${path}`;

  for (const [what, touched, more] of [
    ['nothing: the core screens', [], []],
    [
      'a page: every state of it, and nothing below',
      [file('g/[id]/+page.svelte')],
      ['group-refused'],
    ],
    ['the code of a page', [file('g/[id]/settings/+page.ts')], ['settings']],
    ['the page at the root alone', [file('+page.svelte')], ['floor']],
    ['a layout: all below it', [file('g/+layout.svelte')], ['group-refused', 'settings']],
    ['a component beside a page', [file('you/Part.svelte')], ['about']],
    ['the layout of everything', [file('+layout.svelte')], ids(all.filter(({ core }) => !core))],
    [
      'what every screen is made of',
      ['apps/web/src/lib/i18n/messages/en.json'],
      ids(all.filter(({ core }) => !core)),
    ],
  ] as const)
    test(`a pull request that touches ${what}`, () => {
      const wanted = ids(all).filter((id) =>
        ['welcome', 'group', ...(more as readonly string[])].includes(id),
      );
      expect(ids(inScope(all, 'pr', touched))).toEqual(wanted);
      expect(inScope(all, 'full', touched)).toEqual(all);
    });

  test('as the environment says', () => {
    const wanted = (environment: NodeJS.ProcessEnv): string[] =>
      ids(wantedScreens(environment, all));
    const routesOf = (...files: string[]): string => JSON.stringify(files);
    expect(wanted({})).toEqual(ids(all));
    expect(wanted({ E2E_SCOPE: 'full', E2E_ROUTES: '[]' })).toEqual(ids(all));
    expect(wanted({ E2E_SCOPE: 'pr' })).toEqual(['welcome', 'group']);
    for (const none of ['', '[]'])
      expect(wanted({ E2E_ROUTES: none })).toEqual(['welcome', 'group']);
    expect(wanted({ E2E_ROUTES: routesOf(file('+page.svelte')) })).toEqual([
      ...['welcome', 'floor', 'group'],
    ]);
    expect(() => wanted({ E2E_SCOPE: 'all' })).toThrow('E2E_SCOPE');
    expect(() => wanted({ E2E_ROUTES: '{}' })).toThrow('E2E_ROUTES');
  });
});
