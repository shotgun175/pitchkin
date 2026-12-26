import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { ORIGIN, type Phone } from '../people';

// The frame around the screens on a real phone's browser, with the real server and the service worker.

test.skip(
  () => !['iphone-webkit', 'iphone-chromium'].includes(test.info().project.name),
  'the two browsers of an iPhone are enough',
);

const heading = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('heading', { level: 1, name, exact: true });
/** The words of the tabs. */
const tabs = (page: Page): Promise<string[]> =>
  page.locator('nav a').evaluateAll((all) => all.map((each) => (each.textContent ?? '').trim()));
/** Waits until the service worker has the app, so that it opens without a network. */
const settled = (page: Page): Promise<unknown> =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

test('a phone that is not signed in sees the welcome screen in place of a tab', async ({
  page,
}) => {
  await page.goto('/you');
  await expect(heading(page, 'Pitchkin')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Groups' })).toBeHidden();
  expect(new URL(page.url()).pathname).toBe('/you');
});

test('an account and a guest see their tabs, and the group they are in', async ({
  account,
  group,
  guest,
}) => {
  const ana = await account('Ana');
  const { path } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const bo = await guest(path, 'Bo');
  const see = async ({ page }: Phone, expected: string[]): Promise<void> => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Lakeside trip' })).toContainText('2 people');
    expect(await tabs(page)).toEqual(expected);
    await expect(page.getByRole('link', { name: 'Groups' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  };
  await see(ana, ['Groups', 'Friends', 'Activity', 'You']);
  await expect(ana.page.getByRole('link', { name: 'New group' })).toBeVisible();
  await see(bo, ['Groups', 'Activity', 'You']);
  await expect(bo.page.getByRole('link', { name: 'New group' })).toBeHidden();
});

test('the first start without the server shows the welcome screen, and that it is offline', async ({
  page,
  context,
}) => {
  await page.goto('/privacy');
  await settled(page);
  await context.setOffline(true);
  await page.goto('/');
  await expect(heading(page, 'Pitchkin')).toBeVisible();
  await expect(page.getByText("You're offline.")).toBeVisible();
});

test('a screen that nobody has opened yet has its texts without a network', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await settled(page);
  // The page that brought the worker is not in its care yet; the next one is.
  await page.reload();
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Your privacy' }).tap();
  await expect(heading(page, 'Your privacy')).toBeVisible();
  // Its texts come apart from those of the first page, and one that is missing would leave a hole.
  expect(await page.locator('main :is(h1, h2, p, li):empty').count()).toBe(0);
  await expect(page.locator('main')).toContainText('There are no ads and no trackers.');
});

test('an address that the app does not have says so, and leads home', async ({ page }) => {
  await page.goto('/nowhere/at/all');
  await expect(heading(page, "There's nothing here")).toBeVisible();
  await page.getByRole('link', { name: 'Back to Pitchkin' }).tap();
  await expect(heading(page, 'Pitchkin')).toBeVisible();
  // A new screen gives the focus to its heading.
  await expect(heading(page, 'Pitchkin')).toBeFocused();
});

test('a part of the app that cannot be loaded any more is asked for with a new page', async ({
  browser,
  account,
}) => {
  // Without the worker, which has all the files of its version. Somebody has to be signed in: for anybody
  // else the welcome screen stands in place of the list.
  const context = await browser.newContext({ serviceWorkers: 'block', baseURL: ORIGIN });
  await context.addCookies(await (await account('Ana')).context.cookies());
  const page = await context.newPage();
  await page.goto('/nowhere');
  await expect(heading(page, "There's nothing here")).toBeVisible();
  let isGone = true;
  await page.route('**/_app/immutable/**', (route) => (isGone ? route.abort() : route.fallback()));
  await page.getByRole('link', { name: 'Back to Pitchkin' }).tap();
  await expect(heading(page, "This part couldn't be loaded.")).toBeVisible();
  isGone = false;
  await page.getByRole('button', { name: 'Try again' }).tap();
  await expect(heading(page, 'Groups')).toBeVisible();
  await context.close();
});

test('a phone with an old page, whose parts the server no longer has, is told so', async ({
  browser,
}) => {
  const context = await browser.newContext({ serviceWorkers: 'block', baseURL: ORIGIN });
  const page = await context.newPage();
  await page.goto('/');
  await expect(heading(page, 'Pitchkin')).toBeVisible();
  let isOld = true;
  // The server answers with the page of the app, and a success, for every file that it does not have.
  const html = { contentType: 'text/html', body: '<!doctype html><title>Pitchkin</title>' };
  await page.route('**/_app/immutable/**', (route) =>
    isOld ? route.fulfill(html) : route.fallback(),
  );
  await page.getByRole('link', { name: 'Your privacy' }).tap();
  await expect(heading(page, "This part couldn't be loaded.")).toBeVisible();
  isOld = false;
  await page.getByRole('button', { name: 'Try again' }).tap();
  await expect(heading(page, 'Your privacy')).toBeVisible();
  await context.close();
});

test('a text without a link of ours is refused', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Paste a group link' }).tap();
  const field = page.getByRole('textbox', { name: 'Link' });
  await field.fill('Look at https://example.com/g/1');
  // A sheet that has just opened hears no tap, but a key of the keyboard.
  await field.press('Enter');
  await expect(page.getByText("That isn't a Pitchkin link.")).toBeVisible();
});

test('a message with a link to a group opens the group', async ({ page, account, group }) => {
  const { path, id } = await group(await account('Ana'), { name: 'Lakeside trip', seats: ['Bo'] });
  await page.goto('/');
  await page.getByRole('button', { name: 'Paste a group link' }).tap();
  const field = page.getByRole('textbox', { name: 'Link' });
  await field.fill(`Join us for the trip! ${ORIGIN}${path} See you there`);
  await field.press('Enter');
  // The secret of the link never gets into the address.
  await expect(page).toHaveURL(`${ORIGIN}/g/${id}`);
});

test('the tabs make room while somebody types', async ({ account }) => {
  const { page } = await account('Ana');
  await page.goto('/');
  const bar = page.getByRole('navigation');
  await expect(bar).toBeVisible();
  // The screens with a field and the tabs come later, so the test brings its own fields.
  await page.evaluate(() => {
    const [text, box] = [document.createElement('input'), document.createElement('input')];
    box.type = 'checkbox';
    [text.ariaLabel, box.ariaLabel] = ['What', 'Shared'];
    document.querySelector('main')?.append(text, box);
  });
  await page.getByRole('textbox', { name: 'What' }).focus();
  await expect(bar).toBeHidden();
  await page.getByRole('checkbox', { name: 'Shared' }).focus();
  await expect(bar).toBeVisible();
});
