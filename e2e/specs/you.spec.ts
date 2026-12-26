import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import type { Link } from '../stack';
import { newEntityId, type PhoneOp } from '@pitchkin/engine';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { hasWorker, queueComments } from '../queue';

// The screen You and what it leads to, on a real phone's browser with the real server.

test.skip(() => test.info().project.name !== 'iphone-webkit', 'one browser of an iPhone is enough');

const background = (page: Page): Promise<string> =>
  page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
/** The colors that the browser may give its bar. */
const bars = (page: Page): Promise<string[]> =>
  page
    .locator('meta[name="theme-color"]')
    .evaluateAll((all) => all.map((each) => (each as HTMLMetaElement).content));
const idOf = ({ path }: Link): string => path.slice('/g/'.length, path.indexOf('#'));
/** How many changes the phone holds. */
const held = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      new Promise<number>((done, failed) => {
        const open = indexedDB.open('pitchkin');
        open.onerror = () => failed(new Error('no database'));
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction('outbox').objectStore('outbox').count();
          count.onsuccess = () => {
            db.close();
            done(count.result);
          };
        };
      }),
  );

test('a look that is chosen changes the colors at once, and is there after the page loads again', async ({
  account,
}) => {
  const { page } = await account('Ana');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/you');
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeVisible();
  const light = await background(page);
  await page.getByRole('radio', { name: 'Dark' }).tap();
  await expect.poll(() => background(page)).not.toBe(light);
  const dark = await background(page);
  const [bar] = await bars(page);
  expect(await bars(page)).toEqual([bar, bar]);
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
  expect(await background(page)).toBe(dark);
  expect(await bars(page)).toEqual([bar, bar]);
});

test('a language that is chosen changes every text, and stays', async ({ account }) => {
  const { page } = await account('Ana');
  await page.goto('/you');
  const languages = page.getByRole('radiogroup', { name: 'Language' });
  await expect(languages).toBeVisible();
  /** The texts of the app, without what is the same in every language. */
  const texts = (): Promise<string[]> =>
    page.evaluate(() => {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const all: string[] = [];
      while (walk.nextNode()) {
        const { parentElement, data } = walk.currentNode as Text;
        if (/[a-z]{3}/i.test(data) && !parentElement?.closest('[data-raw], bdi, script, style'))
          all.push(data.trim());
      }
      return all;
    });
  const english = await texts();
  expect(english).toContain('Your privacy');
  await languages.locator('input[value="en-XA"]').tap();
  await expect(page.getByText('Your privacy', { exact: true })).toBeHidden();
  const other = await texts();
  expect(other.filter((text) => english.includes(text))).toEqual([]);
  await page.reload();
  await expect(page.locator('input[value="en-XA"]')).toBeChecked();
  expect(await texts()).toEqual(other);
});

for (const { n, question } of [
  { n: 1, question: "1 change hasn't been sent. Sign out anyway, or wait until you're online?" },
  { n: 3, question: "3 changes haven't been sent. Sign out anyway, or wait until you're online?" },
])
  test(`signing out asks about ${n} unsent, and Wait keeps everything`, async ({
    account,
    group,
  }) => {
    const ana = await account('Ana');
    const trip = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
    const { page, context } = ana;
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Lakeside trip' })).toContainText('2 people');
    await hasWorker(page);
    await context.setOffline(true);
    await queueComments(page, idOf(trip), n);
    await page.goto('/you');
    await page.getByRole('button', { name: 'Sign out', exact: true }).tap();
    const sheet = page.getByRole('dialog', { name: 'Sign out?' });
    await expect(sheet).toContainText(question);
    // The sheet takes no tap in its first moment.
    await page.waitForTimeout(500);
    await sheet.getByRole('button', { name: 'Wait' }).tap();
    await expect(sheet).toBeHidden();
    expect(await held(page)).toBe(n);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();
  });

test('a guest who leaves has nothing on the phone any more', async ({ account, group, guest }) => {
  const ana = await account('Ana');
  const { path } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const { page, context } = await guest(path, 'Bo');
  await page.goto('/you');
  await page.getByRole('button', { name: 'Remove from this phone' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Remove from this phone?' });
  await expect(sheet).toContainText('This removes 1 group from this phone.');
  await expect(sheet).toContainText('Pitchkin in Safari and on your Home Screen');
  await page.waitForTimeout(500);
  await sheet.getByRole('button', { name: 'Remove from this phone' }).tap();
  await expect(page.getByRole('heading', { level: 1, name: 'Pitchkin' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect((await context.cookies()).filter(({ name }) => name.endsWith('pk_s'))).toEqual([]);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});

/** Opens the sheet that asks about signing out, once the phone has so many groups, and gives its words. */
async function askedOn(page: Page, count: number, name: string): Promise<string> {
  await page.goto('/');
  // WebKit on Windows takes up to 4 seconds for three groups, and the server of the tests may stand still for 1.
  await expect(page.locator('main li a')).toHaveCount(count, { timeout: 15_000 });
  await page.goto('/you');
  await page.getByRole('button', { name, exact: true }).tap();
  const sheet = page.locator('dialog[open]');
  await expect(sheet).toContainText('This removes');
  // The sheet takes no tap in its first moment.
  await page.waitForTimeout(500);
  return (await sheet.innerText()).replace(/\s+/g, ' ');
}
/** Makes one change of a group. */
const change = (g: string, op: object): PhoneOp =>
  ({ id: newEntityId(clock, rng), g, at: clock.now(), ...op }) as PhoneOp;

test('an account that joined a group by its link is told that the group does not come back', async ({
  account,
  group,
  join,
  open,
  signIn,
}) => {
  const trip = await group(await account('Ana'), { name: 'Lakeside trip', seats: ['Bo'] });
  const ben = await account('Ben');
  await group(ben, { name: 'Book club', seats: [] });
  await join(ben.context, trip.path, 'Bo');
  const words = await askedOn(ben.page, 2, 'Sign out');
  expect(words).toContain(
    'Your groups are there again when you sign in, but not the one you joined by link. ' +
      'You can come back to it with its link.',
  );
  // That is how it is: once a sign-in brings such a group back, the sentence has to go.
  await ben.page.locator('dialog[open]').getByRole('button', { name: 'Sign out' }).tap();
  await expect(ben.page.getByRole('heading', { level: 1, name: 'Pitchkin' })).toBeVisible();
  const next = await open();
  await signIn(next.context, ben);
  await next.page.goto('/');
  await expect(next.page.getByRole('link', { name: 'Book club' })).toBeVisible();
  await expect(next.page.getByRole('link', { name: 'Lakeside trip' })).toBeHidden();
});

test('a guest is told which groups they can come back to', async ({
  account,
  group,
  guest,
  join,
  sendOps,
}) => {
  const ana = await account('Ana');
  const open = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const shut = await group(ana, { name: 'Book club', seats: ['Bo'] });
  const gone = await group(ana, { name: 'Old flat', seats: ['Bo'] });
  const { page, context } = await guest(open.path, 'Bo');
  await join(context, shut.path, 'Bo');
  await join(context, gone.path, 'Bo');
  const { results } = await sendOps(ana.context, [
    change(idOf(shut), { k: 'link.set', link: { from: shut.secret, to: null } }),
    change(idOf(gone), { k: 'group.delete', b: 1, ep: 1 }),
  ]);
  expect(results.map(({ status }) => status)).toEqual([200, 200]);
  const words = await askedOn(page, 3, 'Remove from this phone');
  expect(words).toContain('This removes 3 groups from this phone.');
  expect(words).toContain('You can come back to 1 of them with its link.');
  expect(words).toContain(
    '1 of them has no link now. To come back, you need a new one from someone in the group.',
  );
});

test('signing out in Safari says what becomes of the Pitchkin on the Home Screen', async ({
  account,
  group,
  guest,
  open,
}) => {
  const trip = await group(await account('Ana'), { name: 'Lakeside trip', seats: ['Bo'] });
  const safari = await guest(trip.path, 'Bo');
  // Signed in together, the two share the cookie and nothing else.
  const home = await open();
  await home.context.addCookies(await safari.context.cookies());
  await home.page.goto('/');
  await expect(home.page.getByRole('link', { name: 'Lakeside trip' })).toContainText('2 people');
  await hasWorker(home.page);
  await home.context.setOffline(true);
  await queueComments(home.page, idOf(trip), 2);
  const words = await askedOn(safari.page, 1, 'Remove from this phone');
  expect(words).toContain(
    "If they are signed in together, what the other one hasn't sent is lost.",
  );
  const sheet = safari.page.locator('dialog[open]');
  await sheet.getByRole('button', { name: 'Remove from this phone' }).tap();
  await expect(safari.page.getByRole('heading', { level: 1, name: 'Pitchkin' })).toBeVisible();
  // And so it is: the other one keeps the group until it is online, and then loses its two changes.
  await home.page.goto('/');
  await expect(home.page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();
  await home.context.setOffline(false);
  await home.page.reload();
  await expect(
    home.page.getByText("2 changes that hadn't been sent were removed too."),
  ).toBeVisible();
  expect(await home.page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
});

test('a group that cannot be loaded is no reason to say that nothing has happened', async ({
  account,
  group,
  guest,
}) => {
  const trip = await group(await account('Ana'), { name: 'Lakeside trip', seats: ['Bo'] });
  const { page, context } = await guest(trip.path, 'Bo');
  await context.route('**/bootstrap*', (route) => route.abort());
  await page.goto('/activity');
  await expect(
    page.getByRole('heading', { name: "Your groups couldn't be loaded yet." }),
  ).toBeVisible();
  await expect(page.getByText('Nothing has happened yet')).toBeHidden();
  await context.unroute('**/bootstrap*');
  await page.reload();
  await expect(page.locator('main li').first()).toBeVisible();
});

test('About shows the diagnostics here, which hold no address and no account', async ({
  account,
}) => {
  const { page, id, email } = await account('Ana');
  await page.goto('/');
  await hasWorker(page);
  await page.goto('/you/about');
  const lines = page.locator('.pk-diagnostics li');
  await expect(lines.first()).toBeVisible();
  await expect(page.locator('.pk-diagnostics')).toContainText('session: account');
  await expect(lines.filter({ hasText: /^worker:\/$/ })).toHaveCount(1);
  const all = (await lines.allTextContents()).join('\n');
  for (const secret of [id, email, 'localhost', 'http', 'Ana']) expect(all).not.toContain(secret);
});

test('privacy and safety can be read without signing in, and without a network', async ({
  page,
  context,
}) => {
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { level: 1, name: 'Your privacy' })).toBeVisible();
  await hasWorker(page);
  await context.setOffline(true);
  await page.goto('/help/safety');
  await expect(
    page.getByRole('heading', { level: 1, name: 'If someone in a group is harassing you' }),
  ).toBeVisible();
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { level: 1, name: 'Your privacy' })).toBeVisible();
});
