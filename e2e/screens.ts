import { expect, type Page } from '@playwright/test';
import { newShortId } from '@pitchkin/engine';
import { rng } from './ports/rng';
import { NAMES, type World } from './world';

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

/** Waits for the heading of a screen, whatever the language. */
const heading = (page: Page): Promise<void> => expect(page.locator('main h1')).toBeVisible();
/** An invite asks the server one thing more than the other screens before there is anything to see. */
const CHECKED = { timeout: 15_000 };
/** Opens the list of groups of a phone, and waits until the trip is in it. */
async function openGroups(page: Page, name: string): Promise<Page> {
  await page.goto('/');
  await expect(page.getByRole('link', { name })).toBeVisible();
  // Its people come a moment after its name.
  await expect(page.locator('main li small')).toBeVisible();
  return page;
}

/** Opens the screen for signing in on a phone. */
async function openSignin(page: Page): Promise<Page> {
  await page.goto('/signin');
  await expect(page.locator('main form')).toBeVisible();
  return page;
}

/** Opens an invite on a phone that nobody has signed in on. */
async function openInvite(w: World): Promise<Page> {
  const page = await w.visitor();
  await page.goto((await w.people.invite()).path);
  await expect(page.locator('main form')).toBeVisible(CHECKED);
  return page;
}

/** Goes on with an email and a password, as far as the email that has to be confirmed. */
async function openVerify(w: World): Promise<{ page: Page; email: string }> {
  const page = await openInvite(w);
  const email = `sam-${newShortId(rng).toLowerCase()}@example.com`;
  await page.locator('main .link').first().click();
  const fields = page.locator('main form input');
  await expect(fields).toHaveCount(3);
  for (const [at, text] of ['Sam', email, 'four words nobody knows'].entries())
    await fields.nth(at).fill(text);
  await page.locator('main form button[type="submit"]').click();
  await expect(fields).toHaveCount(0);
  await expect(page.locator('main form button')).toBeVisible();
  return { page, email };
}

/** Every screen of the app. The sweep looks at each of them. */
export const SCREENS: readonly Screen[] = [
  {
    id: 'welcome',
    route: '/',
    core: true,
    open: async (w) => {
      const page = await w.visitor();
      await page.goto('/');
      await expect(page.locator('main a[href="/signin"]')).toBeVisible();
      return page;
    },
  },
  {
    id: 'groups',
    route: '/',
    core: true,
    open: async (w) => openGroups(await w.robin(), NAMES.trip),
  },
  {
    id: 'groups-empty',
    route: '/',
    open: async (w) => {
      const { page } = await w.people.account('Sam');
      await page.goto('/');
      await expect(page.locator('main h2')).toBeVisible();
      return page;
    },
  },
  {
    id: 'offline',
    route: '/',
    isOffline: true,
    open: async (w) => {
      const page = await openGroups(await w.robin(), NAMES.trip);
      await page.context().setOffline(true);
      await expect(page.locator('[data-banner="offline"]')).toBeVisible();
      return page;
    },
  },
  {
    id: 'signin',
    route: '/signin',
    core: true,
    open: async (w) => openSignin(await w.visitor()),
  },
  {
    id: 'signin-code',
    route: '/signin',
    open: async (w) => {
      const page = await openSignin(await w.visitor());
      await page.locator('main .link').nth(1).click();
      await expect(page.locator('main input')).toHaveCount(1);
      return page;
    },
  },
  {
    id: 'signin-reset-sent',
    route: '/signin',
    open: async (w) => {
      const page = await openSignin(await w.visitor());
      // An email that nobody has. The answer is the same, and no email is sent.
      await page.locator('main input[type="email"]').fill('nobody@example.com');
      await page.locator('main .link').first().click();
      await page.locator('main form button').click();
      await expect(page.locator('main form')).toBeHidden();
      await heading(page);
      return page;
    },
  },
  { id: 'invite', route: '/i/[id]', core: true, open: openInvite },
  {
    id: 'invite-invalid',
    route: '/i/[id]',
    open: async (w) => {
      const page = await w.visitor();
      const { path } = await w.people.invite();
      await page.goto(`${path.slice(0, -4)}AAAA`);
      await expect(page.locator('main h1')).toBeVisible(CHECKED);
      return page;
    },
  },
  { id: 'invite-verify', route: '/i/[id]', open: async (w) => (await openVerify(w)).page },
  {
    id: 'codes',
    route: '/i/[id]',
    core: true,
    open: async (w) => {
      const { page, email } = await openVerify(w);
      const mail = await page.context().newPage();
      await mail.goto(await w.people.mailLink(email, 'VERIFY_EMAIL'));
      await mail.close();
      await page.locator('main form button').click();
      await expect(page.locator('main ol li')).toHaveCount(10);
      return page;
    },
  },
  {
    id: 'error',
    route: '/',
    open: async (w) => {
      const page = await w.visitor();
      await page.goto('/nowhere');
      await heading(page);
      return page;
    },
  },
  {
    id: 'ended',
    route: '/',
    open: async (w) => {
      const { page, context } = await w.people.account('Sam');
      await page.goto('/');
      await expect(page.locator('main h2')).toBeVisible();
      // Somebody signs this phone out from elsewhere, and it hears of it at its next sync.
      const cookies = await context.cookies();
      expect((await w.people.api(context, 'POST', '/api/auth/signout')).ok()).toBe(true);
      await context.addCookies(cookies);
      await page.evaluate(() => dispatchEvent(new Event('online')));
      await expect(page.locator('main h2')).toBeHidden();
      await heading(page);
      return page;
    },
  },
  {
    id: 'floor',
    route: '/',
    open: async (w) => {
      const page = await w.visitor();
      await page.addInitScript(() => Reflect.deleteProperty(window, 'CompressionStream'));
      await page.goto('/');
      await heading(page);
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
