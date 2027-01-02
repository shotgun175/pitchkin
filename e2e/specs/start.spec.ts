import { expect, test } from '../fixtures';

// What a phone shows while the app starts. Firefox holds the whole page at the first look into its storage,
// for a second and more on a first visit, so the screen has to be there before that.

test.skip(
  () => !['iphone-webkit', 'iphone-chromium', 'firefox-policy'].includes(test.info().project.name),
  'one phone for each engine is enough',
);

test('the first screen is drawn before the app looks into its storage', async ({ page }) => {
  await page.addInitScript(() => {
    const { getItem } = Storage.prototype;
    const seen: string[] = [];
    Object.assign(window, { seen });
    let drawn = '';
    // Each frame draws what was there when its callbacks ran.
    const look = (): void => {
      drawn = document.querySelector('h1')?.textContent ?? '';
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    Storage.prototype.getItem = function (key) {
      if (key === 'pending_signout') seen.push(drawn);
      return getItem.call(this, key);
    };
  });
  await page.goto('/privacy');
  const title = await page.getByRole('heading', { level: 1 }).textContent();
  expect(title).not.toBe('');
  const seen = (): Promise<string[]> =>
    page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  await expect.poll(async () => (await seen()).length).toBeGreaterThan(0);
  expect((await seen())[0]).toBe(title);
});
