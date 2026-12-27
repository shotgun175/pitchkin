import type { BrowserContext, Page } from '@playwright/test';
import { expect, test as base } from '../fixtures';
import { askStack, startFront } from '../front';

// A browser can bring a page back out of its memory as it was left. Somebody may have signed out meanwhile, of
// which such a page has heard nothing. Chromium gives up a page in its memory as soon as another tab of the app
// says something or wants a lock that it holds, so after a sign-out there it is loaded anew. What another
// browser would show meanwhile is held by the cover, which the first test looks at.

/** The whole Chromium asks its maker for things of its own, which the proxy refuses and which say nothing of the app. */
const OWN = /\.(?:google|googleapis)\.com:443$/;

const test = base.extend({
  offsiteProxy: [
    async ({ offsiteProxy }, use) => {
      const { hosts } = offsiteProxy;
      const push = hosts.push.bind(hosts);
      hosts.push = (...asked) => push(...asked.filter((host) => !OWN.test(host)));
      await use(offsiteProxy);
    },
    { scope: 'worker' },
  ],
});

test.skip(
  () => test.info().project.name !== 'iphone-chromium',
  'Playwright keeps no page in the memory of WebKit',
);
// Only the whole Chromium has such a memory, and Playwright turns it off, since most tests would not expect it.
test.use({
  channel: 'chromium',
  launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] },
});

type Back = {
  persisted: boolean;
  /** What the page has shown since, one entry for each moment in which that changed. */
  seen: string[];
};
const COVERED = '(covered)';

/** Lets a page write down what it shows from the moment in which it comes back. */
const watch = (page: Page): Promise<unknown> =>
  page.addInitScript((covered) => {
    addEventListener('pageshow', ({ persisted }) => {
      const seen: string[] = [];
      Object.assign(window, { cameBack: { persisted, seen } });
      const look = (): void => {
        const { visibility } = getComputedStyle(document.querySelector('main') ?? document.body);
        const now = visibility === 'hidden' ? covered : document.body.innerText;
        if (seen.at(-1) !== now) seen.push(now);
        requestAnimationFrame(look);
      };
      look();
    });
  }, COVERED);

/** Leaves a page for one of another address, does something, and goes back. */
async function goAndComeBack(page: Page, meanwhile: () => Promise<void>): Promise<void> {
  const away = await startFront((request, body) =>
    request.url === '/away'
      ? Promise.resolve({
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: Buffer.from('<!doctype html><title>Away</title>'),
        })
      : askStack(request, body),
  );
  try {
    await page.goto(`${away.origin}/away`);
    await expect(page).toHaveTitle('Away');
    await meanwhile();
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveTitle('Pitchkin');
    await expect(page.locator('main')).toBeVisible();
  } finally {
    away.stop();
  }
}

const back = (page: Page): Promise<Back | undefined> =>
  page.evaluate(() => (window as { cameBack?: Back }).cameBack);

/** Signs the phone out in a new tab. */
async function signOutElsewhere(context: BrowserContext): Promise<void> {
  const other = await context.newPage();
  await other.goto('/you');
  await other.getByRole('button', { name: 'Sign out', exact: true }).tap();
  await other
    .getByRole('dialog', { name: 'Sign out?' })
    .getByRole('button', { name: 'Sign out', exact: true })
    .press('Enter');
  await expect(other.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible({
    timeout: 20_000,
  });
}

test('a page that comes back is covered until it has looked who is here', async ({
  account,
  group,
}) => {
  const ana = await account('Ana');
  const { page } = ana;
  await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  await watch(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();
  await goAndComeBack(page, () => Promise.resolve());
  await expect(page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();
  const { persisted, seen = [] } = (await back(page)) ?? {};
  // Without this the page has only loaded again, and the test would prove nothing.
  expect(persisted).toBe(true);
  expect(seen[0]).toBe(COVERED);
  expect(seen.at(-1)).toContain('Lakeside trip');
});

test('a page that comes back after a sign-out in another tab shows nothing of before', async ({
  account,
  group,
}) => {
  const ana = await account('Ana');
  await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const { page, context } = ana;
  await watch(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();
  await goAndComeBack(page, () => signOutElsewhere(context));
  await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByText('Lakeside trip')).toHaveCount(0);
  expect((await back(page))?.seen.join('\n')).not.toContain('Lakeside trip');
});
