import type { Page, Route } from '@playwright/test';
import { newEntityId, type PhoneOp, type SyncReply, type SyncRequest } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import type { Phone } from '../people';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { cutOff, hasWorker, queuePeople, sentBy } from '../queue';

// What a person makes without a network is kept, and goes out once when there is one again: the built app
// and its service worker against the real server.

test.skip(
  () => test.info().project.name !== 'iphone-chromium',
  'Playwright has its tools for service workers there alone',
);
// Two rounds of the sync are seconds apart, and the wait after one that failed is longer.
test.setTimeout(60_000);

/** How long a phone may take to begin a round and to have its answer. */
const ROUND = { timeout: 10_000 };

const heading = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('heading', { level: 1, name, exact: true });
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
const people = (page: Page): ReturnType<Page['locator']> => page.locator('main li');
const unsent = (page: Page): ReturnType<Page['locator']> =>
  people(page).getByText('Not sent yet', { exact: true });

/** Opens the list of groups on a phone, and once more from the service worker. */
async function openApp({ page }: Pick<Phone, 'page'>): Promise<void> {
  await page.goto('/');
  await expect(heading(page, 'Groups')).toBeVisible();
  await hasWorker(page);
  await page.reload();
  await expect(heading(page, 'Groups')).toBeVisible();
}

/** Adds a person on the screen of a group. */
async function add(page: Page, name: string): Promise<void> {
  await button(page, 'Add someone').tap();
  const field = page.getByRole('dialog').getByRole('textbox', { name: 'Name' });
  await field.fill(name);
  await field.press('Enter');
  await expect(page.getByText(`Added ${name}.`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
}

/** Makes a group on the screen for that. */
async function makeGroup(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name: 'New group' }).tap();
  await page.getByRole('textbox', { name: 'Name of the group' }).fill(name);
  await button(page, 'Make the group').tap();
  await expect(heading(page, name)).toBeVisible();
}

/** Opens the app of the same account on another phone. */
async function second({ context }: Phone, open: () => Promise<Phone>): Promise<Page> {
  const other = await open();
  await other.context.addCookies(await context.cookies());
  await other.page.goto('/');
  return other.page;
}

test('the app opens at every address without a network', async ({ account, group }) => {
  const ana = await account('Ana');
  const { id } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const { page, context } = ana;
  await openApp(ana);
  await page.getByRole('link', { name: 'Lakeside trip' }).tap();
  await expect(people(page)).toHaveCount(2);
  await cutOff(context);

  const opens = async (path: string, title: ReturnType<Page['locator']>): Promise<void> => {
    for (const answer of [await page.goto(path), await page.reload()]) {
      expect(answer?.fromServiceWorker(), path).toBe(true);
      await expect(title).toBeVisible();
      expect(new URL(page.url()).pathname).toBe(path);
    }
  };
  await opens('/', heading(page, 'Groups'));
  await expect(page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();
  await expect(page.getByText("You're offline.")).toBeVisible();
  await opens(`/g/${id}`, heading(page, 'Lakeside trip'));
  await expect(people(page)).toHaveCount(2);
  // What an invite shows is its own matter; here only the app has to be there.
  await opens('/i/AAAAAAAAAAAAAAAAAAAAAA', page.locator('main h1'));
});

test('a group and a person made without a network stay, and go out together once [offline.create]', async ({
  account,
  open,
}) => {
  const ana = await account('Ana');
  const { page, context } = ana;
  await openApp(ana);
  const connect = await cutOff(context);
  const sent = sentBy(context);
  await makeGroup(page, 'Lakeside trip');
  await add(page, 'Bo');
  const isThere = async (): Promise<void> => {
    await expect(people(page)).toHaveText([/Ana.*You/, /Bo.*Not sent yet/]);
    // The group itself has a mark as well.
    await expect(page.getByText('Not sent yet', { exact: true })).toHaveCount(2);
  };
  await isThere();
  await page.reload();
  await expect(heading(page, 'Lakeside trip')).toBeVisible();
  await isThere();
  expect(sent).toEqual([]);

  // The answer waits until the test has seen that the marks wait for it.
  let arrive = (): void => undefined;
  const may = new Promise<void>((done) => (arrive = done));
  const answers: SyncReply[] = [];
  await context.route('**/api/sync', async (route) => {
    const answer = await route.fetch();
    if ((route.request().postDataJSON() as SyncRequest).ops.length > 0) {
      answers.push((await answer.json()) as SyncReply);
      await may;
    }
    await route.fulfill({ response: answer });
  });
  await connect();
  await expect.poll(() => answers.length, ROUND).toBe(1);
  await isThere();
  arrive();
  await expect(page.getByText('Not sent yet', { exact: true })).toHaveCount(0);
  await expect(people(page)).toHaveCount(2);
  expect(sent.map((ops) => ops.map(({ k }) => k))).toEqual([['group.create', 'seat.add']]);
  expect(answers[0]?.results.map(({ id, status }) => ({ id, status }))).toEqual(
    sent[0]?.map(({ id }) => ({ id, status: 200 })),
  );

  const other = await second(ana, open);
  await other.getByRole('link', { name: 'Lakeside trip' }).tap();
  await expect(people(other)).toHaveText([/Ana.*You/, 'Bo']);
});

test('a person added to a group that was deleted meanwhile waits until it is back [group.add_person]', async ({
  account,
  group,
  guest,
  sendOps,
}) => {
  const ana = await account('Ana');
  const { id: g, path } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const bo = await guest(path, 'Bo');
  await openApp(bo);
  const { page, context } = bo;
  await page.getByRole('link', { name: 'Lakeside trip' }).tap();
  await expect(people(page)).toHaveCount(2);
  const connect = await cutOff(context);
  await add(page, 'Kim');

  /** Changes the group on Ana's phone. */
  const change = async (k: 'group.delete' | 'group.restore', b: number): Promise<void> => {
    const op: PhoneOp = { id: newEntityId(clock, rng), g, at: clock.now(), k, b, ep: 1 };
    const { results } = await sendOps(ana.context, [op]);
    expect(results).toMatchObject([{ id: op.id, status: 200 }]);
  };
  await change('group.delete', 1);
  await connect();
  const why = page.getByText('Someone deleted this group. When it is back, send this again.');
  await expect(why).toBeVisible(ROUND);
  await expect(people(page).filter({ hasText: 'Kim' })).toContainText("Couldn't be sent");
  const reasons = await page.evaluate(
    () =>
      new Promise((done, failed) => {
        const open = indexedDB.open('pitchkin');
        open.onerror = () => failed(new Error('no database'));
        open.onsuccess = () => {
          const all = open.result.transaction('outbox').objectStore('outbox').getAll();
          all.onsuccess = () => {
            open.result.close();
            done((all.result as { reason: string | null }[]).map(({ reason }) => reason));
          };
        };
      }),
  );
  expect(reasons).toEqual(['group_deleted']);
  await page.reload();
  await expect(why).toBeVisible();

  await change('group.restore', 2);
  await button(page, 'Send again').tap();
  await expect(why).toBeHidden();
  await expect(unsent(page)).toHaveCount(0, ROUND);
  await expect(people(page).filter({ hasText: 'Kim' })).toHaveCount(1);
  await ana.page.goto(`/g/${g}`);
  await expect(people(ana.page)).toHaveText([/Ana.*You/, 'Bo', 'Kim']);
});

test('sixty people that wait go out in two requests, and each loses its mark with its own answer', async ({
  account,
  group,
}) => {
  const ana = await account('Ana');
  const { id } = await group(ana, { name: 'Lakeside trip', seats: [] });
  const { page, context } = ana;
  await openApp(ana);
  await page.getByRole('link', { name: 'Lakeside trip' }).tap();
  await expect(people(page)).toHaveCount(1);
  const connect = await cutOff(context);
  const names = Array.from({ length: 60 }, (_, n) => `Person ${String(n + 1).padStart(2, '0')}`);
  const ids = await queuePeople(page, id, names);
  await page.reload();
  await expect(unsent(page)).toHaveCount(60);

  const sent = sentBy(context);
  const held: Route[] = [];
  await context.route('**/api/sync', async (route) => {
    const isLast = (route.request().postDataJSON() as SyncRequest).ops.length === 10;
    if (isLast) held.push(route);
    else await route.fallback();
  });
  await connect();
  await expect.poll(() => held.length, ROUND).toBe(1);
  await expect(unsent(page)).toHaveCount(10);
  await expect(people(page).filter({ hasText: 'Not sent yet' })).toHaveText(
    names.slice(50).map((name) => new RegExp(name)),
  );
  await held[0]?.continue();
  await expect(unsent(page)).toHaveCount(0);
  expect(sent.map((ops) => ops.map((op) => op.id))).toEqual([ids.slice(0, 50), ids.slice(50)]);
  await expect(page.getByText('61 people', { exact: true })).toBeVisible();
});

test('a group made while only the server is away goes out by itself, later each time [group.create]', async ({
  account,
  open,
}) => {
  const ana = await account('Ana');
  const { page, context } = ana;
  await openApp(ana);
  // The browser has a network, so nothing will tell the app that the server is back.
  // Each round tries to send what waits, and after that to hear what is new.
  const tries: number[] = [];
  await context.route('**/api/sync', async (route) => {
    if ((route.request().postDataJSON() as SyncRequest).ops.length > 0) tries.push(clock.now());
    if (tries.length <= 2) await route.abort();
    else await route.fallback();
  });
  const sent = sentBy(context);
  await makeGroup(page, 'Lakeside trip');
  const mark = page.getByText('Not sent yet', { exact: true });
  await expect(mark).toBeVisible();
  await expect(mark).toBeHidden({ timeout: 30_000 });
  // The first wait takes 2.5 to 7.5 seconds and the second 5 to 15; the clock alone would ask after 30.
  const [first = 0, next = 0, last = 0] = tries;
  expect(next - first).toBeGreaterThanOrEqual(2_400);
  expect(next - first).toBeLessThan(10_000);
  expect(last - next).toBeGreaterThanOrEqual(4_900);
  expect(last - next).toBeLessThan(18_000);
  const made = sent.map((ops) => ops.map(({ id }) => id));
  expect(made).toEqual([made[0], made[0], made[0]]);
  const other = await second(ana, open);
  await expect(other.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();
});

test('what was made without a network goes again soon when the first try after it fails', async ({
  account,
}) => {
  const ana = await account('Ana');
  const { page, context } = ana;
  await openApp(ana);
  const connect = await cutOff(context);
  await makeGroup(page, 'Lakeside trip');
  // The browser says that there is a network before anything comes through, as after a tunnel.
  const tries: number[] = [];
  await context.route('**/api/sync', async (route) => {
    if ((route.request().postDataJSON() as SyncRequest).ops.length > 0) tries.push(clock.now());
    if (tries.length <= 1) await route.abort();
    else await route.fallback();
  });
  await connect();
  await expect.poll(() => tries.length, { timeout: 20_000 }).toBe(2);
  const [first = 0, next = 0] = tries;
  expect(next - first).toBeGreaterThanOrEqual(2_400);
  expect(next - first).toBeLessThan(10_000);
  await expect(page.getByText('Not sent yet', { exact: true })).toBeHidden(ROUND);
});

test('a change that is being sent when the person signs out is given up at once', async ({
  account,
  group,
}) => {
  const ana = await account('Ana');
  const { id } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const { page, context } = ana;
  await openApp(ana);
  await page.getByRole('link', { name: 'Lakeside trip' }).tap();
  await expect(people(page)).toHaveCount(2);
  const sent = sentBy(context);
  // It never gets an answer, and the browser says when the page gives it up.
  await context.route('**/api/sync', async (route) => {
    if ((route.request().postDataJSON() as SyncRequest).ops.length === 0) await route.fallback();
  });
  const givenUp = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/api/sync'),
  );
  await add(page, 'Kim');
  await expect.poll(() => sent.length, ROUND).toBe(1);

  await page.getByRole('link', { name: 'You', exact: true }).tap();
  await button(page, 'Sign out').tap();
  const sheet = page.getByRole('dialog', { name: 'Sign out?' });
  await expect(sheet.getByText(/^1 change hasn't been sent\./)).toBeVisible();
  // A key is always meant; a tap in the first moment of a sheet is not.
  await sheet.getByRole('button', { name: 'Sign out anyway' }).press('Enter');
  await givenUp;
  await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible({
    timeout: 20_000,
  });
  // Neither the page that starts now nor a later round sends it.
  await page.waitForTimeout(3_000);
  expect(sent).toHaveLength(1);
  await page.goto(`/g/${id}`);
  await expect(page.locator('main h1')).toHaveText(/^(?!Loading)./);
  await expect(page.getByText('Kim')).toHaveCount(0);
});

test('two tabs that come back online send each change once', async ({ account, group }) => {
  const ana = await account('Ana');
  const { id } = await group(ana, { name: 'Lakeside trip', seats: [] });
  const { page, context } = ana;
  await openApp(ana);
  await page.getByRole('link', { name: 'Lakeside trip' }).tap();
  await expect(people(page)).toHaveCount(1);
  const connect = await cutOff(context);
  const ids = await queuePeople(page, id, ['Bo', 'Cleo', 'Dan', 'Eve', 'Finn']);
  const other = await context.newPage();
  const tabs = [page, other];
  await Promise.all(tabs.map((tab) => tab.goto(`/g/${id}`)));
  for (const tab of tabs) await expect(unsent(tab)).toHaveCount(5);

  const sent = sentBy(context);
  await connect();
  for (const tab of tabs) {
    await expect(unsent(tab)).toHaveCount(0, ROUND);
    await expect(people(tab)).toHaveCount(6);
  }
  // Another round of each tab, which would send what it still took for unsent.
  await page.waitForTimeout(2_500);
  await Promise.all(tabs.map((tab) => tab.evaluate(() => void dispatchEvent(new Event('online')))));
  await page.waitForTimeout(2_500);
  const all = sent.flat().map((op) => op.id);
  expect(ids.map((each) => all.filter((one) => one === each).length)).toEqual([1, 1, 1, 1, 1]);
  expect(all).toHaveLength(5);
});
