import type { BrowserContext, Page, Route } from '@playwright/test';
import type { SyncReply } from '@pitchkin/engine';
import { expect, test as base } from '../fixtures';
import type { Phone } from '../people';
import { cutOff, hasWorker, queuePeople, sentBy } from '../queue';
import { BUILD_IDS, startSite, TT_MARK, type BuildName, type Site } from '../two-builds';

// How a phone gets from one version of the app to the next, with two builds that are really different and the
// service worker of the browser. Each test has an address of its own (two-builds.ts).

const test = base.extend<{ site: Site }>({
  // Playwright wants a pattern here, also of a fixture that needs no other.
  // eslint-disable-next-line no-empty-pattern
  site: async ({}, use) => {
    const site = await startSite();
    await use(site);
    site.stop();
  },
});
test.skip(
  () => test.info().project.name !== 'iphone-chromium',
  'only there the tests can look at a service worker',
);
test.setTimeout(60_000);

/** How long a new version may take to be fetched, to take over, and to be shown. */
const TURN = { timeout: 15_000 };

const heading = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('heading', { level: 1, name, exact: true });
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
const people = (page: Page): ReturnType<Page['locator']> => page.locator('main li');
const update = (page: Page): ReturnType<Page['locator']> => page.locator('[data-banner="update"]');

/** Says which build a page is from. */
const buildOf = (page: Page): Promise<string | undefined> =>
  page.evaluate(
    () => /\bversion: "([^"]+)"/.exec([...document.scripts].map((s) => s.text).join())?.[1],
  );
/** Waits until a page is from a build and shows something. */
async function isFrom(page: Page, build: BuildName): Promise<void> {
  // The page may load again at any moment, and then nothing can be asked.
  await expect.poll(() => buildOf(page).catch(() => null), TURN).toBe(BUILD_IDS[build]);
  await expect(page.locator('main h1')).toBeVisible();
}
/** Lists the caches of the phone with the paths that they hold. */
const cached = (page: Page): Promise<Record<string, string[]>> =>
  page.evaluate(async () => {
    const all: [string, string[]][] = [];
    for (const name of await caches.keys()) {
      const files = await (await caches.open(name)).keys();
      all.push([name, files.map(({ url }) => new URL(url).pathname).sort()]);
    }
    return Object.fromEntries(all);
  });
const cacheNames = async (page: Page): Promise<string[]> => Object.keys(await cached(page)).sort();
/** Counts how often a page is loaded from now on. */
function loadsOf(page: Page): { n: number } {
  const loads = { n: 0 };
  page.on('load', () => (loads.n += 1));
  return loads;
}
/** Uses a page, so that no new version comes there by itself any more. */
const touch = (page: Page): Promise<void> => page.keyboard.press('Shift');
/** Has the browser look for a new version, and waits until that has its files. */
async function fetchNext(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.update();
  });
  await expect
    .poll(
      () =>
        page.evaluate(
          async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state,
        ),
      TURN,
    )
    .toBe('installed');
}
/**
 * Ends the workers that run. A debugger, which Playwright is, can keep the old one alive after it was told to
 * make room; without one this has never been seen.
 */
async function endWorkers(context: BrowserContext, page: Page): Promise<void> {
  const session = await context.newCDPSession(page);
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  await session.detach();
}

/** Opens the app of a phone, once more from the service worker, and uses it. */
async function openApp(page: Page, site: Site, path = '/'): Promise<void> {
  await page.goto(site.origin);
  await expect(heading(page, 'Groups')).toBeVisible();
  await hasWorker(page);
  await page.goto(`${site.origin}${path}`);
  await expect(page.locator('main h1')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  await touch(page);
}

/** Refuses every round of the sync, until the function that it gives is called. */
async function refuseRounds(context: BrowserContext): Promise<() => Promise<void>> {
  const refuse = (route: Route): Promise<void> => route.abort();
  await context.route('**/api/sync', refuse);
  return () => context.unroute('**/api/sync', refuse);
}

/** A phone in a group with one person who could not be sent yet, although there is a network. */
async function withUnsent(
  ana: Phone,
  g: string,
  site: Site,
): Promise<{ send: () => Promise<void> }> {
  const { page, context } = ana;
  await openApp(page, site, `/g/${g}`);
  await expect(people(page)).toHaveCount(1);
  const connect = await cutOff(context);
  await queuePeople(page, g, ['Kim']);
  const send = await refuseRounds(context);
  await page.reload();
  await expect(people(page)).toHaveText([/Ana/, /Kim.*Not sent yet/]);
  await touch(page);
  await connect();
  return { send };
}

test('the cache holds what a start needs, and no answer of the server about a person', async ({
  account,
  site,
}) => {
  const { page } = await account('Ana');
  await openApp(page, site);
  const all = await cached(page);
  expect(Object.keys(all)).toEqual([`shell-${BUILD_IDS.a}`]);
  const files = all[`shell-${BUILD_IDS.a}`] ?? [];
  expect(files).toContain('/');
  expect(files.filter((path) => path.endsWith('.woff2'))).toHaveLength(2);
  expect(files.filter((path) => path.startsWith('/api'))).toEqual([]);
  // Every script and style of the page is there.
  const wanted = await page
    .locator('head link[rel="modulepreload"], head link[rel="stylesheet"], head script[src]')
    .evaluateAll((tags) =>
      tags.map((tag) => new URL(tag.getAttribute('href') ?? tag.getAttribute('src') ?? '', origin)),
    )
    .then((urls) => urls.map(({ pathname }) => pathname));
  expect(wanted.length).toBeGreaterThan(5);
  expect(files).toEqual(expect.arrayContaining(wanted));
});

test('a new version comes by itself to a page that was just opened, when nothing waits', async ({
  account,
  site,
}) => {
  const { page } = await account('Ana');
  await openApp(page, site);
  await isFrom(page, 'a');
  site.serve('b');
  await fetchNext(page);
  // Nobody is taken out of what they do.
  await expect(update(page)).toContainText('A new version is ready.');
  expect(await buildOf(page)).toBe(BUILD_IDS.a);
  const loads = loadsOf(page);
  await endWorkers(page.context(), page);
  await page.reload();
  await isFrom(page, 'b');
  await expect.poll(() => cacheNames(page), TURN).toEqual([`shell-${BUILD_IDS.b}`]);
  await expect(update(page)).toBeHidden();
  await page.waitForTimeout(1_000);
  // Once by the test, and once more by the app.
  expect(loads.n).toBe(2);
});

test('with a change that waits the new version waits too, and the button brings it after that', async ({
  account,
  group,
  site,
}) => {
  const ana = await account('Ana');
  const { page, context } = ana;
  const { id } = await group(ana, { name: 'Lakeside trip', seats: [] });
  const { send } = await withUnsent(ana, id, site);
  site.serve('b');
  await fetchNext(page);
  await expect(update(page)).toContainText('A new version is ready. Your changes are sent first.');
  const loads = loadsOf(page);
  // The page that begins now would take the version by itself, if nothing waited.
  await page.reload();
  await expect(people(page)).toHaveCount(2);
  await page.waitForTimeout(3_500);
  expect(await buildOf(page)).toBe(BUILD_IDS.a);
  expect(loads.n).toBe(1);

  await send();
  await page.evaluate(() => void dispatchEvent(new Event('online')));
  await expect(page.getByText('Not sent yet', { exact: true })).toHaveCount(0, TURN);
  await expect(update(page)).toHaveText(/A new version is ready\.\s*Update/);
  await endWorkers(context, page);
  await update(page).getByRole('button', { name: 'Update' }).tap();
  await isFrom(page, 'b');
  await expect(people(page)).toHaveText([/Ana/, 'Kim']);
  await expect.poll(() => cacheNames(page), TURN).toEqual([`shell-${BUILD_IDS.b}`]);
  expect(loads.n).toBe(2);
});

test('a version that the server refuses goes at once, and what waits stays on the phone', async ({
  account,
  group,
  site,
}) => {
  const ana = await account('Ana');
  const { page, context } = ana;
  const { id } = await group(ana, { name: 'Lakeside trip', seats: [] });
  const { send } = await withUnsent(ana, id, site);
  site.serve('b');
  const demand = async (route: Route): Promise<void> => {
    const answer = await route.fetch();
    const reply = (await answer.json()) as SyncReply;
    const config = { ...reply.config, min_version: '99.0.0' };
    await route.fulfill({ response: answer, json: { ...reply, config } });
  };
  await context.route('**/api/sync', demand);
  await send();
  const sent = sentBy(context);
  const loads = loadsOf(page);
  await page.evaluate(() => void dispatchEvent(new Event('online')));
  await isFrom(page, 'b');
  await expect(people(page)).toHaveText([/Ana/, /Kim.*Not sent yet/]);
  await expect.poll(() => cacheNames(page), TURN).toEqual([`shell-${BUILD_IDS.b}`]);
  // The new one is refused as well. It says so, and does not load again and again.
  await page.waitForTimeout(3_000);
  expect(loads.n).toBe(1);
  await context.unroute('**/api/sync', demand);
  expect(sent.length).toBeGreaterThan(0);
});

test('a half-filled form in another tab keeps its text, and that tab follows after it is sent', async ({
  account,
  group,
  site,
}) => {
  const ana = await account('Ana');
  const { page, context } = ana;
  await group(ana, { name: 'Book club', seats: [] });
  await openApp(page, site);
  // Now the tab has all files of the screen that it goes to. Without one the router would load the new version
  // by itself, and nobody could see whether the app does.
  await page.getByRole('link', { name: 'Book club' }).tap();
  await expect(heading(page, 'Book club')).toBeVisible();
  await page.getByRole('link', { name: 'Back', exact: true }).tap();
  await page.getByRole('link', { name: 'New group' }).tap();
  const field = page.getByRole('textbox', { name: 'Name of the group' });
  await field.fill('Lakeside trip');
  const loads = loadsOf(page);
  const other = await context.newPage();
  await other.goto(site.origin);
  await expect(heading(other, 'Groups')).toBeVisible();
  await touch(other);
  site.serve('b');
  await fetchNext(other);
  await endWorkers(context, other);
  await update(other).getByRole('button', { name: 'Update' }).tap();
  await isFrom(other, 'b');
  await page.waitForTimeout(2_000);
  expect(await buildOf(page)).toBe(BUILD_IDS.a);
  await expect(field).toHaveValue('Lakeside trip');
  expect(loads.n).toBe(0);

  await button(page, 'Make the group').tap();
  await isFrom(page, 'b');
  await expect(heading(page, 'Lakeside trip')).toBeVisible();
  await page.waitForTimeout(2_000);
  expect(loads.n).toBe(1);
});

test('a version that differs in tt.js alone replaces the cache as well', async ({
  account,
  site,
}) => {
  const { page, context } = await account('Ana');
  site.serve('b');
  await openApp(page, site);
  await isFrom(page, 'b');
  const files = (await cached(page))[`shell-${BUILD_IDS.b}`];
  site.serve('tt');
  await fetchNext(page);
  await endWorkers(context, page);
  await update(page).getByRole('button', { name: 'Update' }).tap();
  await isFrom(page, 'tt');
  await expect
    .poll(() => cached(page), TURN)
    .toEqual({
      [`shell-${BUILD_IDS.tt}`]: files,
    });
  await cutOff(context);
  expect(await page.evaluate(async () => (await fetch('/tt.js')).text())).toContain(TT_MARK);
});

test('the kill switch takes the offline app off the phone and leaves what the person made', async ({
  account,
  group,
  site,
}) => {
  const ana = await account('Ana');
  const { page } = ana;
  const { id } = await group(ana, { name: 'Lakeside trip', seats: [] });
  await withUnsent(ana, id, site);
  /** Every row of the phone, but of the table that the sync writes at each round only who is here. */
  const rows = (): Promise<Record<string, unknown[]>> =>
    page.evaluate(
      () =>
        new Promise<Record<string, unknown[]>>((done, failed) => {
          const open = indexedDB.open('pitchkin');
          open.onerror = () => failed(new Error('no database'));
          open.onsuccess = () => {
            const names = [...open.result.objectStoreNames];
            const tx = open.result.transaction(names);
            const all = names.map((name) => [name, tx.objectStore(name).getAll()] as const);
            tx.oncomplete = () => {
              open.result.close();
              done(Object.fromEntries(all.map(([name, { result }]) => [name, result])));
            };
          };
        }),
    );
  /** How often the change was tried says how many rounds there were. */
  const still = async (): Promise<unknown> => {
    const { outbox = [], meta = [], ...others } = await rows();
    const who = (meta as { value: { identity?: unknown } }[]).map(({ value }) => value.identity);
    expect(who.filter(Boolean)).toHaveLength(1);
    return { ...others, who, outbox: outbox.map((item) => ({ ...(item as object), tries: 0 })) };
  };
  const before = await still();
  const loads = loadsOf(page);
  site.serve('kill');
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.update();
  });
  await isFrom(page, 'kill');
  const left = (): Promise<unknown> =>
    page.evaluate(async () => [
      (await navigator.serviceWorker.getRegistrations()).length,
      await caches.keys(),
    ]);
  await expect.poll(left, TURN).toEqual([0, []]);
  await page.waitForTimeout(5_000);
  expect(await left()).toEqual([0, []]);
  expect(loads.n).toBe(1);
  await expect(people(page)).toHaveText([/Ana/, /Kim.*Not sent yet/]);
  expect(await still()).toEqual(before);
});
