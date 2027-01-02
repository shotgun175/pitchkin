import type { Page, Request } from '@playwright/test';
import type { SyncRequest } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import type { Phone } from '../people';
import { clock } from '../ports/clock';

// Making a group and changing it, on two phones with the real server between them.

const project = (): string => test.info().project.name;
const heading = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('heading', { level: 1, name, exact: true });
const people = (page: Page): ReturnType<Page['locator']> => page.locator('main li');
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
/** Waits until the service worker has the app, so that it opens without a network. */
const settled = (page: Page): Promise<unknown> =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
/** Has the app ask the server now, as when the person comes back to it. */
const comeBack = (page: Page): Promise<void> =>
  page.evaluate(() => void dispatchEvent(new Event('online')));
/** Another phone of the same account. */
async function second({ context }: Phone, open: () => Promise<Phone>): Promise<Page> {
  const other = await open();
  await other.context.addCookies(await context.cookies());
  return other.page;
}
/** Adds people on the screen of a group, one after the other. */
async function add(page: Page, ...names: string[]): Promise<void> {
  await button(page, 'Add someone').tap();
  const field = page.getByRole('dialog').getByRole('textbox', { name: 'Name' });
  for (const name of names) {
    await field.fill(name);
    await field.press('Enter');
    await expect(page.getByText(`Added ${name}.`)).toBeVisible();
    await expect(field).toHaveValue('');
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
}

test(
  'a group and its people made without a network are kept, and sent in one go',
  { tag: '@core' },
  async ({ account, open }) => {
    test.skip(project() !== 'iphone-chromium', 'only there a page opens again without a network');
    const ana = await account('Ana');
    const { page, context } = ana;
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'New group' })).toBeVisible();
    await settled(page);
    await page.reload();
    await expect(page.getByRole('link', { name: 'New group' })).toBeVisible();

    await context.setOffline(true);
    await page.getByRole('link', { name: 'New group' }).tap();
    await page.getByRole('textbox', { name: 'Name of the group' }).fill('Lakeside trip');
    // A finger is on the words, which lie over the box.
    await page.getByText('Trip', { exact: true }).tap();
    await expect(page.getByRole('radio', { name: 'Trip' })).toBeChecked();
    await button(page, 'Make the group').tap();
    await expect(heading(page, 'Lakeside trip')).toBeVisible();
    await add(page, 'Bo', 'Cleo');
    await page.reload();
    await expect(heading(page, 'Lakeside trip')).toBeVisible();
    await expect(people(page)).toHaveText([/Ana.*You/, /Bo.*Not sent yet/, /Cleo.*Not sent yet/]);
    // Nothing leads back into the form.
    await page.goBack();
    await expect(heading(page, 'Groups')).toBeVisible();
    await page.getByRole('link', { name: 'Lakeside trip' }).tap();
    // Until the group is there nothing says "Not sent yet", as after it was sent.
    await expect(people(page).getByText('Not sent yet')).toHaveCount(2);

    const sent: SyncRequest['ops'][] = [];
    page.on('request', (request: Request) => {
      if (!request.url().endsWith('/api/sync')) return;
      const { ops } = request.postDataJSON() as SyncRequest;
      if (ops.length > 0) sent.push(ops);
    });
    await context.setOffline(false);
    await expect(people(page).getByText('Not sent yet')).toHaveCount(0);
    await expect(people(page)).toHaveCount(3);
    expect(sent.map((ops) => ops.map(({ k }) => k))).toEqual([
      ['group.create', 'seat.add', 'seat.add'],
    ]);

    const other = await second(ana, open);
    await other.goto('/');
    await other.getByRole('link', { name: 'Lakeside trip' }).tap();
    await expect(people(other)).toHaveText([/Ana.*You/, 'Bo', 'Cleo']);
  },
);

test.describe('in the settings', () => {
  test.skip(() => project() !== 'iphone-webkit', 'one browser is enough');

  test('a new name never goes over a newer one [group.rename]', async ({
    account,
    group,
    open,
  }) => {
    const ana = await account('Ana');
    const { id } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
    const other = await second(ana, open);
    const field = (page: Page): ReturnType<Page['getByRole']> =>
      page.getByRole('textbox', { name: 'Name of the group' });
    for (const page of [ana.page, other]) {
      await page.goto(`/g/${id}/settings`);
      // The first time the phone has to load the group, with many slow requests in WebKit on Windows.
      await expect(field(page)).toHaveValue('Lakeside trip', { timeout: 15_000 });
    }
    await field(ana.page).fill('Mountain trip');
    await button(ana.page, 'Save').tap();
    await expect(ana.page.getByText('Saved.')).toBeVisible();

    await field(other).fill('Seaside trip');
    await button(other, 'Save').tap();
    await expect(
      other.getByText('Someone changed this just now. Check it and try again.'),
    ).toBeVisible();
    await expect(other.getByText('The name is now Mountain trip.')).toBeVisible();
    await expect(field(other)).toHaveValue('Seaside trip');
    await button(other, 'Save').tap();
    await expect(other.getByText('Saved.')).toBeVisible();
    await comeBack(ana.page);
    await expect(field(ana.page)).toHaveValue('Seaside trip');
  });

  test('a group is deleted and brought back [group.restore_deleted]', async ({
    account,
    group,
  }) => {
    const ana = await account('Ana');
    const { page } = ana;
    const { id } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
    await page.goto(`/g/${id}`);
    await page.getByRole('link', { name: 'Settings' }).tap();
    await button(page, 'Delete the group').tap();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByText('Anyone in it can bring it back for 90 days.')).toBeVisible();
    /** The last day for that, as the phone writes it. */
    const lastDay = (): Promise<string> =>
      page.evaluate(
        (at) => new Intl.DateTimeFormat(navigator.language, { dateStyle: 'long' }).format(at),
        clock.now() + 90 * 86_400_000,
      );
    // Midnight may come in between.
    const days = [await lastDay()];
    await sheet.getByRole('button', { name: 'Delete the group' }).press('Enter');
    const until = page.getByText(/^This group was deleted\. Anyone in it can bring it back until/);
    await expect(until).toBeVisible();
    days.push(await lastDay());
    const words = (await until.innerText()).replace(/[\u2066-\u2069]/g, '').trim();
    expect(
      days.map((day) => `This group was deleted. Anyone in it can bring it back until ${day}.`),
    ).toContain(words);
    await page.getByRole('link', { name: 'Back' }).tap();
    await expect(heading(page, 'Lakeside trip')).toBeVisible();
    await expect(button(page, 'Add someone')).toBeHidden();
    await page.getByRole('link', { name: 'Settings' }).tap();
    await button(page, 'Bring it back').tap();
    await expect(button(page, 'Delete the group')).toBeEnabled();
    await page.getByRole('link', { name: 'Back' }).tap();
    await expect(button(page, 'Add someone')).toBeVisible();
  });
});
