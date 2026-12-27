import { expect, type Page } from '@playwright/test';
import { newEntityId, newShortId } from '@pitchkin/engine';
import { randomText } from './people';
import { clock } from './ports/clock';
import { rng } from './ports/rng';
import { hasWorker, queueComments } from './queue';
import { heading } from './texts';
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
  /** Why its first control loads a new page. The sweep taps the next one instead, if there is one. */
  loadsAnew?: string;
  /** Opens it on a phone of the world, and comes back when all of it is there. */
  open(w: World): Promise<Page>;
};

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
  await heading(page, 'invite.title');
  return page;
}

/** Goes on with an email and a password, as far as the email that has to be confirmed. */
async function openVerify(w: World): Promise<{ page: Page; email: string }> {
  const page = await openInvite(w);
  const email = `sam-${newShortId(rng).toLowerCase()}@example.com`;
  await page.locator('main .link').first().click();
  const fields = page.locator('main form input');
  await expect(fields).toHaveCount(3);
  for (const [at, text] of [w.names.sam, email, 'four words nobody knows'].entries())
    await fields.nth(at).fill(text);
  await page.locator('main form button[type="submit"]').click();
  await heading(page, 'verify.title');
  return { page, email };
}

/** Opens a page, and waits for its title, which is the text of a key. */
async function openPage(page: Page, path: string, title: string): Promise<Page> {
  await page.goto(path);
  await heading(page, title);
  return page;
}
/** Opens the screen You, and waits until it has read the settings. */
async function openYou(page: Page): Promise<Page> {
  await page.goto('/you');
  // The language decides the words, so it looks for what everybody has: how the app is to look.
  await expect(page.getByRole('radio').first()).toBeVisible();
  return page;
}

/**
 * How long a group may take to be there the first time. In the WebKit of these tests every request to the
 * database of the phone takes a tick of the clock of Windows, about 15 ms, to read as well as to write, and a
 * group takes hundreds. That says nothing of a real phone. The server of the tests can be slow as well.
 */
const FIRST_TIME = { timeout: 15_000 };

/** Makes a group for a screen that changes it, and opens it on the phone of its maker. */
async function openOwnGroup(w: World): Promise<{ page: Page; g: string }> {
  const owner = await w.people.account(w.names.robin);
  const { id } = await w.people.group(owner, { name: w.names.trip, seats: [w.names.bo] });
  await owner.page.goto(`/g/${id}`);
  await expect(owner.page.locator('main li')).toHaveCount(2, FIRST_TIME);
  return { page: owner.page, g: id };
}
/** Adds a person on the screen of a group. */
async function addPerson(page: Page, name: string): Promise<void> {
  const before = await page.locator('main li').count();
  await page.locator('main button[data-kind="spark"]').click();
  // A sheet that has just opened is deaf to a tap, but not to a key.
  await page.locator('dialog[open] input').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('main li')).toHaveCount(before + 1);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

/** A guest who has added somebody to a group without a network, which the phone then still has not. */
async function openUnsent(w: World): Promise<Page> {
  const owner = await w.people.account(w.names.robin);
  const { id, path } = await w.people.group(owner, { name: w.names.trip, seats: [w.names.bo] });
  const { page } = await w.people.guest(path, w.names.bo);
  await page.goto(`/g/${id}`);
  await expect(page.locator('main li')).toHaveCount(2, FIRST_TIME);
  await page.context().setOffline(true);
  await addPerson(page, w.names.others[0]);
  return page;
}
/** Signs in on the screen that is open, which leads to a question before the password is sent. */
async function askAtSignin(page: Page): Promise<void> {
  await page.locator('main input[type="email"]').fill('nobody@example.com');
  await page.locator('main input[type="password"]').fill('four words for nobody');
  await page.keyboard.press('Enter');
  // The first question holds another sheet, which is closed.
  await expect(page.locator('dialog[open] h2').first()).toBeVisible();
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
    open: async (w) => openGroups(await w.robin(), w.names.trip),
  },
  {
    id: 'groups-empty',
    route: '/',
    open: async (w) => {
      const { page } = await w.people.account(w.names.sam);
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
      const page = await openGroups(await w.robin(), w.names.trip);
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
      await heading(page, 'reset.sent_title');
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
      await heading(page, 'invite.invalid_title');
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
      await heading(page, 'codes.title');
      await expect(page.locator('main ol li')).toHaveCount(10);
      return page;
    },
  },
  {
    id: 'signin-kept',
    route: '/signin',
    isOffline: true,
    open: async (w) => {
      const page = await openUnsent(w);
      // The session of the guest ends, and what they made stays.
      await page.context().clearCookies();
      await page.context().setOffline(false);
      await page.goto('/');
      await expect(page.locator('main a[href="/signin"]')).toBeVisible();
      await askAtSignin(await openSignin(page));
      return page;
    },
  },
  {
    id: 'signin-unsent',
    route: '/signin',
    isOffline: true,
    open: async (w) => {
      const page = await openUnsent(w);
      // The network is back, but what the guest made does not get through. Playwright's own way to stop a request
      // does not work in WebKit once the service worker has the page.
      await page.addInitScript(() => {
        const { fetch: send } = window;
        window.fetch = (url, init) =>
          url === '/api/sync' ? Promise.reject(new TypeError('no network')) : send(url, init);
      });
      await page.context().setOffline(false);
      await askAtSignin(await openSignin(page));
      return page;
    },
  },
  {
    id: 'new-group',
    route: '/new',
    open: async (w) => {
      const page = await w.robin();
      await page.goto('/new');
      await expect(page.locator('main form button[type="submit"]')).toBeEnabled();
      return page;
    },
  },
  {
    id: 'group',
    route: '/g/[id]',
    core: true,
    open: async (w) => {
      const page = await w.robin();
      await page.goto(`/g/${(await w.trip()).id}`);
      await expect(page.locator('main li')).toHaveCount(4, FIRST_TIME);
      return page;
    },
  },
  {
    id: 'group-pending',
    route: '/g/[id]',
    isOffline: true,
    open: async (w) => {
      const { page } = await openOwnGroup(w);
      await page.context().setOffline(true);
      await expect(page.locator('[data-banner="offline"]')).toBeVisible();
      await addPerson(page, w.names.others[0]);
      return page;
    },
  },
  {
    id: 'group-refused',
    route: '/g/[id]',
    isOffline: true,
    open: async (w) => {
      const { page, g } = await openOwnGroup(w);
      await page.context().setOffline(true);
      await addPerson(page, w.names.others[0]);
      // Meanwhile somebody deletes the group, and brings it back once the server has refused Kim.
      const life = (k: 'group.delete' | 'group.restore', b: number): Promise<unknown> =>
        w.people.sendOps(page.context(), [
          { id: newEntityId(clock, rng), g, at: clock.now(), k, b, ep: 1 },
        ]);
      await life('group.delete', 1);
      await page.context().setOffline(false);
      await expect(page.locator('main li button')).toHaveCount(2);
      await life('group.restore', 2);
      await page.evaluate(() => dispatchEvent(new Event('online')));
      await expect(page.locator('main button[data-kind="spark"]')).toBeVisible();
      return page;
    },
  },
  {
    id: 'group-deleted',
    route: '/g/[id]',
    open: async (w) => {
      const { page, g } = await openOwnGroup(w);
      await w.people.sendOps(page.context(), [
        { id: newEntityId(clock, rng), g, at: clock.now(), k: 'group.delete', b: 1, ep: 1 },
      ]);
      await page.reload();
      // At first the phone shows what it had; the banner comes with the first answer of the server.
      await expect(page.locator('main [data-tone="warn"]')).toBeVisible();
      await expect(page.locator('main button[data-kind="spark"]')).toBeHidden();
      return page;
    },
  },
  {
    id: 'group-gone',
    route: '/g/[id]',
    open: async (w) => {
      const page = await w.robin();
      await page.goto(`/g/${newEntityId(clock, rng)}`);
      await expect(page.locator('main > button[data-kind="main"]')).toBeVisible();
      return page;
    },
  },
  {
    id: 'settings',
    route: '/g/[id]/settings',
    open: async (w) => {
      const { page, g } = await openOwnGroup(w);
      await page.goto(`/g/${g}/settings`);
      await expect(page.locator('main button[data-kind="danger"]')).toBeEnabled();
      return page;
    },
  },
  {
    id: 'share',
    route: '/g/[id]/share',
    open: async (w) => {
      const page = await w.robin();
      await page.goto(`/g/${(await w.trip()).id}/share`);
      await heading(page, 'groups.share');
      // The link itself stays covered, and so out of the pictures.
      await expect(page.locator('main section [aria-hidden="true"]').first()).toBeVisible();
      return page;
    },
  },
  {
    id: 'join',
    route: '/g/[id]',
    core: true,
    open: async (w) => {
      const page = await w.visitor();
      await page.goto((await w.trip()).path);
      await expect(page.locator('main li')).toHaveCount(3);
      return page;
    },
  },
  {
    id: 'join-kept',
    route: '/g/[id]',
    // For a while, in which the app tries to send what was made.
    isOffline: true,
    open: async (w) => {
      const { path, id } = await w.trip();
      const { page, context } = await w.people.guest(path, w.names.bo);
      await page.goto(`/g/${id}`);
      await expect(page.locator('main li')).toHaveCount(4);
      await context.setOffline(true);
      await addPerson(page, w.names.sam);
      // The server forgets the phone, and then the link is opened once more.
      const cookies = await context.cookies();
      await context.clearCookies();
      await context.addCookies(cookies.map((cookie) => ({ ...cookie, value: 'x'.repeat(43) })));
      await context.setOffline(false);
      await page.evaluate(() => dispatchEvent(new Event('online')));
      await expect(page.locator('[data-banner="expired"]')).toBeVisible();
      await page.goto(path);
      await expect(page.locator('main li small').first()).toBeVisible();
      return page;
    },
  },
  {
    id: 'join-restore',
    route: '/g/[id]',
    open: async (w) => {
      const page = await w.visitor();
      const seats = [w.names.bo, ...w.names.others].map((name) => ({ id: newShortId(rng), name }));
      // Only a sweep of the server that looks back a year puts a group away.
      await page.route('**/api/join/peek', (route) =>
        route.fulfill({
          json: {
            deleted: true,
            restorable_until: Date.UTC(2027, 2, 4, 12),
            name: w.names.trip,
            seats,
          },
        }),
      );
      await page.goto(`/g/${newEntityId(clock, rng)}#${'s'.repeat(22)}`);
      await expect(page.locator('main [data-tone="warn"]')).toBeVisible();
      return page;
    },
  },
  {
    id: 'join-closed',
    route: '/g/[id]',
    open: async (w) => {
      const page = await w.visitor();
      const { id } = await w.trip();
      await page.goto(`/g/${id}#${'s'.repeat(22)}`);
      await heading(page, 'join.closed_title');
      return page;
    },
  },
  {
    id: 'error',
    route: '/',
    open: async (w) => {
      const page = await w.visitor();
      await page.goto('/nowhere');
      await heading(page, 'error.nothing');
      return page;
    },
  },
  {
    id: 'ended',
    route: '/',
    loadsAnew: 'Continue starts the app again without the account that ended',
    open: async (w) => {
      const { page, context } = await w.people.account(w.names.sam);
      await page.goto('/');
      await expect(page.locator('main h2')).toBeVisible();
      // Somebody signs this phone out from elsewhere, and it hears of it at its next sync.
      const cookies = await context.cookies();
      expect((await w.people.api(context, 'POST', '/api/auth/signout')).ok()).toBe(true);
      await context.addCookies(cookies);
      await page.evaluate(() => dispatchEvent(new Event('online')));
      await expect(page.locator('main h2')).toBeHidden();
      await heading(page, 'ended.title');
      return page;
    },
  },
  {
    id: 'you',
    route: '/you',
    core: true,
    open: async (w) => openYou(await w.robin()),
  },
  { id: 'you-guest', route: '/you', open: async (w) => openYou(await w.bo()) },
  {
    id: 'you-signout-ask',
    route: '/you',
    isOffline: true,
    open: async (w) => {
      const { page, context } = await w.people.account(w.names.sam);
      const { path } = await w.people.group(
        { context },
        { name: w.names.club, seats: [w.names.others[0]] },
      );
      await page.goto('/');
      await expect(page.locator('main li small')).toBeVisible();
      await hasWorker(page);
      await context.setOffline(true);
      await queueComments(page, path.slice('/g/'.length, path.indexOf('#')), 3);
      await openYou(page);
      // The phone of some projects has no touch.
      await page.locator('main > button').last().click();
      await expect(page.locator('dialog[open] strong')).toBeVisible();
      return page;
    },
  },
  {
    id: 'about',
    route: '/you/about',
    open: async (w) => {
      const page = await openPage(await w.robin(), '/you/about', 'about.title');
      await expect(page.locator('.pk-diagnostics li').first()).toBeVisible();
      return page;
    },
  },
  {
    id: 'activity',
    route: '/activity',
    open: async (w) => {
      const page = await openGroups(await w.robin(), w.names.trip);
      await page.goto('/activity');
      await expect(page.locator('main li').first()).toBeVisible();
      return page;
    },
  },
  {
    id: 'activity-empty',
    route: '/activity',
    open: async (w) => {
      // An account has its own sign-in there, so only a guest whose last place has ended sees none.
      const { people } = w;
      const { context } = await people.account(w.names.sam);
      const { id, path, secret } = await people.group(
        { context },
        { name: w.names.club, seats: [] },
      );
      const { page } = await people.guest(path, w.names.others[0]);
      const to = randomText(16);
      const at = clock.now();
      const { results } = await people.sendOps(context, [
        { id: newEntityId(clock, rng), g: id, at, k: 'link.reset', link: { from: secret, to } },
      ]);
      expect(results.map(({ status }) => status)).toEqual([200]);
      await page.goto('/activity');
      await expect(page.locator('main h2')).toBeVisible();
      return page;
    },
  },
  {
    id: 'friends',
    route: '/friends',
    open: async (w) => openPage(await w.robin(), '/friends', 'tab.friends'),
  },
  {
    id: 'privacy',
    route: '/privacy',
    open: async (w) => openPage(await w.visitor(), '/privacy', 'privacy.title'),
  },
  {
    id: 'safety',
    route: '/help/safety',
    open: async (w) => openPage(await w.visitor(), '/help/safety', 'safety.title'),
  },
  {
    id: 'floor',
    route: '/',
    open: async (w) => {
      const page = await w.visitor();
      await page.addInitScript(() => Reflect.deleteProperty(window, 'CompressionStream'));
      await page.goto('/');
      await heading(page, 'floor.title');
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
