import type { Page } from '@playwright/test';
import { test as guarded } from '../fixtures';

// Not one of these names the check that it is about: every test has it, whether it asks for it or not.

/** A fixture of a spec that needs the page once the test and its hooks are over. */
const test = guarded.extend<{ look: undefined }>({
  look: async ({ page }, use, testInfo) => {
    await use(undefined);
    await testInfo.attach('seen by a fixture', { body: await page.title() });
  },
});

const open = async (page: Page): Promise<void> => {
  const url = 'http://localhost:4173/failing';
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>still open</title><p>Failing</p>' }),
  );
  await page.goto(url);
};

test('its page asks for another machine', async ({ page }) => {
  await open(page);
  await page.evaluate(() => fetch('https://example.com/a').catch(() => undefined));
});

test('something other than a page asks for another machine', async ({ request }) => {
  await request.get('http://example.com/a');
});

test.describe('after a request that no test has answered for', () => {
  test.beforeAll(({ offsiteProxy }) => {
    offsiteProxy.hosts.push('example.com:81');
  });
  test('it empties the lists', ({ offsite }) => {
    offsite.hosts.length = 0;
  });
});

test.describe('with something that needs the page afterwards', () => {
  test.afterEach(async ({ page }, testInfo) => {
    await testInfo.attach('seen by a hook', { body: await page.title() });
  });
  test('it fails by itself', async ({ page, look }) => {
    await open(page);
    throw new Error(`on purpose ${String(look)}`);
  });
});

test.describe('at the end of its worker', () => {
  test.afterAll(({ offsiteProxy }) => {
    offsiteProxy.hosts.push('example.com:82');
  });
  test('it passes', () => undefined);
});
