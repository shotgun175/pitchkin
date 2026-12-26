import type { Page } from '@playwright/test';
import { hearRefusals, listen, refusalsOf, refusedIn } from '../console';
import { expect, test } from '../fixtures';
import { withPasskeys } from '../passkey';
import { isWholeWalk } from '../policy-walk';
import { hasWorker } from '../queue';
import { OWNER_INVITE } from '../stack';

// One person goes through the app as it is deployed, from the first link to the end, and the content policy
// refuses nothing on the way. What a screen does only after a tap is seen here and nowhere else.
//
// What later work adds to the walk: a bill, the scan of a receipt on the phone, the picture of a receipt, and
// the export.

const heading = (page: Page, name: string): Promise<void> =>
  expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('link', { name, exact: true });

/** Makes the first account with the link of the owner, and takes its recovery codes in every way there is. */
async function signUp(page: Page): Promise<void> {
  await withPasskeys(page);
  await page.goto(OWNER_INVITE.path);
  await heading(page, "You're invited to Pitchkin");
  await page.getByLabel('Your name').fill('Robin');
  await button(page, 'Create a passkey').click();
  await heading(page, 'Save your recovery codes');
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    link(page, 'Download as text').click(),
  ]);
  expect(await file.failure()).toBeNull();
  await button(page, 'Copy').click();
  await expect(page.getByText(/^Copied\./)).toBeVisible();
  await button(page, 'Save to your password manager').click();
  await expect(page.getByText(/^If your phone asked to save them/)).toBeVisible();
  await page.getByRole('switch', { name: 'I saved them' }).click();
  await button(page, 'Done').click();
}

/** Opens a page by its link on another one, and goes back. */
async function visit(page: Page, name: string, title: string): Promise<void> {
  await link(page, name).click();
  await heading(page, title);
  await link(page, 'Back').click();
}

/**
 * Has the phone get a new version of the app. The browser takes a worker for a new one when its address is
 * another; that is given to it by a page without scripts, because the policy of the app lets nobody else do so.
 */
async function update(page: Page): Promise<void> {
  await hasWorker(page);
  let loads = 0;
  page.on('load', () => (loads += 1));
  const plain = await page.context().newPage();
  await plain.goto('/robots.txt');
  await plain.evaluate(() => void navigator.serviceWorker.register('/service-worker.js?new'));
  const go = button(page, 'Update');
  await expect(go).toBeVisible({ timeout: 30_000 });
  await plain.close();
  await go.click();
  // The page that comes then asks for the worker by its usual address, so there is one more to take over. It
  // may do so by itself.
  const state = async (): Promise<string> => {
    if (loads === 1 && (await go.isVisible())) await go.click({ timeout: 1_000 });
    return page.evaluate(async () => {
      const { active, waiting, installing } = await navigator.serviceWorker.ready;
      const isDone = waiting === null && installing === null;
      return isDone && active !== null ? new URL(active.scriptURL).search : 'busy';
    });
  };
  // The page may load again at any moment, and then nothing can be asked.
  await expect
    .poll(async () => [await state().catch(() => 'gone'), loads], { timeout: 45_000 })
    .toEqual(['', 2]);
}

test('nothing is refused on a walk through the whole app', async ({
  browserName,
  open,
  account,
}) => {
  test.skip(!isWholeWalk() && browserName !== 'chromium', 'the other engines walk in the night');
  test.setTimeout(120_000);
  // Only Chromium can play a phone with a passkey. Elsewhere the person is signed in already.
  const isNew = browserName === 'chromium';
  const { page, context } = isNew ? await open() : await account('Robin');
  if (isNew) await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const faults: string[] = [];
  listen(context, faults, false, true);
  const refusals = refusalsOf(context);
  // Also what was refused in a page that is gone by the time of a look, as in the one that signs out.
  await hearRefusals(context);
  /** Looks at what was refused until now, and whether the page that is here counts at all. */
  const look = async (): Promise<void> => {
    expect(await refusedIn(page)).toEqual({});
    expect(faults).toEqual([]);
  };

  await test.step('come in', async () => {
    if (isNew) await signUp(page);
    else await page.goto('/');
    await heading(page, 'Groups');
    // The first sync of the first page, before there was an account.
    expect([...refusals]).toEqual(isNew ? ['401 /api/sync'] : []);
    refusals.clear();
    await look();
  });

  await test.step('make a group, add a person and share it', async () => {
    await link(page, 'New group').click();
    await page.getByRole('textbox', { name: 'Name of the group' }).fill('Lakeside trip');
    await button(page, 'Make the group').click();
    await heading(page, 'Lakeside trip');
    await button(page, 'Add someone').click();
    const field = page.getByRole('dialog').getByRole('textbox', { name: 'Name' });
    await field.fill('Kim');
    // A sheet that has just opened hears no tap, but a key of the keyboard.
    await field.press('Enter');
    await expect(page.getByText('Added Kim.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('main li')).toHaveText([/Robin.*You/, 'Kim']);
    await link(page, 'Share the link').click();
    await heading(page, 'Share the link');
    await button(page, 'Show the link').click();
    await expect(page.getByText(/\/g\/[0-9a-f-]{36}#[\w-]{22}$/)).toBeVisible();
    await link(page, 'Back').click();
    await visit(page, 'Settings', 'Settings');
    await heading(page, 'Lakeside trip');
    await link(page, 'Back').click();
    await heading(page, 'Groups');
  });

  await test.step('open every fixed page and change the look', async () => {
    await link(page, 'Friends').click();
    await heading(page, 'Friends');
    await link(page, 'Activity').click();
    await heading(page, 'Activity');
    await link(page, 'You').click();
    await heading(page, 'You');
    const background = (): Promise<string> =>
      page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    const light = await background();
    await page.getByRole('radio', { name: 'Dark' }).click();
    await expect.poll(background).not.toBe(light);
    await visit(page, 'If someone is bothering you', 'If someone in a group is harassing you');
    await visit(page, 'Your privacy', 'Your privacy');
    await visit(page, 'About Pitchkin', 'About Pitchkin');
    await heading(page, 'You');
    await look();
  });

  await test.step('take a new version of the app', async () => {
    await update(page);
    await heading(page, 'You');
    await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
    await look();
  });

  await test.step('sign out', async () => {
    await button(page, 'Sign out').click();
    await expect(page.locator('dialog[open]')).toContainText('This removes');
    await look();
    // A sync of before may still be on its way.
    await Promise.all([
      page.waitForResponse((each) => each.url().endsWith('/api/sync') && each.status() === 401),
      page.locator('dialog[open]').getByRole('button', { name: 'Sign out' }).press('Enter'),
    ]);
    await heading(page, 'Pitchkin');
    await link(page, 'Sign in').click();
    await heading(page, 'Sign in');
    await look();
    expect([...refusals]).toEqual(['401 /api/sync']);
  });
});
