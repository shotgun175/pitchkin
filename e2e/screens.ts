import { expect, type Page } from '@playwright/test';
import type { World } from './world';

/** A screen of the app in one of its states. handbook/testing.md says how to add one. */
export type Screen = {
  id: string;
  /** The route that shows it, as the folder of its +page.svelte says: /g/[id]. */
  route: string;
  /** Swept for every pull request, whatever it changed. */
  core?: true;
  /** Its phone has no network, so the browser may say that a request to the API did not arrive. */
  isOffline?: true;
  /** Opens it on a phone of the world, and comes back when all of it is there. */
  open(w: World): Promise<Page>;
};

/** Every screen of the app. The sweep looks at each of them. */
export const SCREENS: readonly Screen[] = [
  {
    id: 'welcome',
    route: '/',
    core: true,
    open: async (w) => {
      const page = await w.visitor();
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Pitchkin' })).toBeVisible();
      return page;
    },
  },
];

const ROUTES = 'apps/web/src/routes';

/**
 * Chooses the screens to sweep.
 *
 * @param all The screens.
 * @param scope All of them, or for a pull request the core ones and those that it touches.
 * @param touched The files that it changed and that can change how a screen looks, as scripts/changes.mjs finds
 *   them. A page concerns the screens of its own route; any other file of a route, such as a layout, those of
 *   every route below it too; a file that belongs to no route concerns every screen.
 */
export function inScope(
  all: readonly Screen[],
  scope: 'pr' | 'full',
  touched: readonly string[],
): readonly Screen[] {
  if (scope === 'full' || touched.some((file) => !file.startsWith(`${ROUTES}/`))) return all;
  const places = touched.map((file) => {
    const at = file.lastIndexOf('/');
    return {
      folder: file.slice(ROUTES.length, at),
      isPage: /^\+page[.@]/.test(file.slice(at + 1)),
    };
  });
  return all.filter(
    ({ core, route }) =>
      core === true ||
      places.some(({ folder, isPage }) =>
        isPage ? route === (folder || '/') : `${route}/`.startsWith(`${folder}/`),
      ),
  );
}

/**
 * Reads from the environment what to sweep. E2E_SCOPE decides when it is there. CI gives a pull request the
 * routes that it touches in E2E_ROUTES; a run by hand has neither and sweeps everything.
 */
export function wantedScreens(
  { E2E_SCOPE: scope, E2E_ROUTES: routes }: NodeJS.ProcessEnv,
  all: readonly Screen[] = SCREENS,
): readonly Screen[] {
  if (scope !== undefined && scope !== 'pr' && scope !== 'full')
    throw new Error('E2E_SCOPE is neither pr nor full');
  // The step before it may have failed and given an empty text.
  const touched: unknown = JSON.parse(routes === undefined || routes === '' ? '[]' : routes);
  if (!Array.isArray(touched) || !touched.every((file) => typeof file === 'string'))
    throw new Error('E2E_ROUTES is no list of files');
  return inScope(all, scope ?? (routes === undefined ? 'full' : 'pr'), touched);
}
