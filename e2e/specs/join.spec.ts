import type { Page, Route } from '@playwright/test';
import { newEntityId, newShortId, type Join, type PhoneOp } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import { ORIGIN } from '../people';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';

// A link is opened, and somebody joins: with the real server, on phones that were never here before.

const project = (): string => test.info().project.name;
const heading = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('heading', { level: 1, name, exact: true });
const rows = (page: Page): ReturnType<Page['locator']> => page.locator('main li');
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
/** Answers in the sheet. A sheet that has just opened is deaf to a tap, but not to a key. */
const answer = (page: Page, name: string): Promise<void> =>
  page.getByRole('dialog').getByRole('button', { name, exact: true }).press('Enter');
/** Joins as a name of the list. */
async function joinAs(page: Page, name: string): Promise<void> {
  await rows(page).getByRole('button', { name }).click();
  await answer(page, `Join as ${name}`);
}
const TRIP = { name: 'Lakeside trip', seats: ['Bo', 'Kim'] };
const base = (g: string): { id: string; g: string; at: number } => ({
  id: newEntityId(clock, rng),
  g,
  at: clock.now(),
});
const addSeat = (g: string, name: string): PhoneOp => ({
  ...base(g),
  k: 'seat.add',
  e: newShortId(rng),
  s: { name, st: 'active' },
});

test(
  'a link leads into the group, and its secret is nowhere afterwards [group.join_by_link]',
  { tag: '@core' },
  async ({ page, account, group }) => {
    test.skip(!['iphone-webkit', 'firefox-policy'].includes(project()), 'two browsers are enough');
    const ana = await account('Ana');
    const { path, secret, id } = await group(ana, TRIP);
    const asked: string[] = [];
    page.on('request', (request) => {
      asked.push(`${request.url()} ${request.headers()['referer'] ?? ''}`);
    });
    await page.goto('/');
    await page.goto(path);
    await expect(heading(page, 'Lakeside trip')).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');
    await expect(rows(page)).toHaveText(['Bo', 'Kim']);
    await joinAs(page, 'Kim');
    await expect(rows(page)).toHaveText([/Kim.*You/, /Ana/, 'Bo']);
    expect(page.url()).toBe(`${ORIGIN}/g/${id}`);
    // Nothing leads back to the secret, and it is stored nowhere but in the copy of the group.
    await page.goBack();
    await expect(page).toHaveURL(`${ORIGIN}/`);
    await page.goForward();
    await expect(heading(page, 'Lakeside trip')).toBeVisible();
    expect(page.url()).toBe(`${ORIGIN}/g/${id}`);
    expect(asked.filter((each) => each.includes(secret))).toEqual([]);
    const stored = await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    );
    expect(stored).not.toContain(secret);
    expect(await page.content()).not.toContain(secret);
  },
);

test.describe('a link', () => {
  test.skip(() => project() !== 'iphone-webkit', 'one browser is enough');

  test('takes in somebody who was not on the list', async ({ page, account, group }) => {
    const { path } = await group(await account('Ana'), TRIP);
    await page.goto(path);
    // Whoever reads first comes back by the arrow, though no address has the secret any more.
    for (const [link, title] of [
      ['Your privacy', 'Your privacy'],
      ['Have an account? Sign in', 'Sign in'],
    ] as const) {
      await page.getByRole('link', { name: link, exact: true }).tap();
      await expect(heading(page, title)).toBeVisible();
      await page.getByRole('link', { name: 'Back', exact: true }).tap();
      await expect(rows(page)).toHaveText(['Bo', 'Kim']);
    }
    await button(page, "I'm not on the list").tap();
    await page.getByRole('textbox', { name: 'Your name' }).fill('Noor');
    await button(page, 'Join').tap();
    await expect(rows(page)).toHaveText([/Noor.*You/, /Ana/, 'Bo', 'Kim']);
  });

  test('gives one name to two phones, and shows no name with an account', async ({
    account,
    group,
    guest,
    open,
  }) => {
    const { path } = await group(await account('Ana'), TRIP);
    await guest(path, 'Kim');
    const { page } = await open();
    await page.goto(path);
    // Ana has an account. Kim is a guest on another phone, and may be the same person here.
    await expect(rows(page)).toHaveText(['Bo', 'Kim']);
    await joinAs(page, 'Kim');
    await expect(rows(page)).toHaveText([/Kim.*You/, /Ana/, 'Bo']);
  });

  test('that was changed opens nothing, and the new one does', async ({ account, group, page }) => {
    const ana = await account('Ana');
    const { id, path } = await group(ana, TRIP);
    await ana.page.goto(`/g/${id}`);
    await ana.page.getByRole('link', { name: 'Share the link' }).tap();
    await button(ana.page, 'Make a new link').tap();
    await answer(ana.page, 'Make a new link');
    await expect(ana.page.getByText("There's a new link")).toBeVisible();
    await button(ana.page, 'Show the link').tap();
    const link = await ana.page.locator('main .whole').innerText();
    expect(link).toMatch(new RegExp(`^${ORIGIN}/g/${id}#[\\w-]{22}$`));

    await page.goto(path);
    await expect(heading(page, "This link doesn't work anymore")).toBeVisible();
    await expect(page.getByText('Ask someone in the group for the new one.')).toBeVisible();
    await page.goto(link);
    await expect(rows(page)).toHaveText(['Bo', 'Kim']);
    // Whoever is in the group is still in it.
    await ana.page.reload();
    await ana.page.goto(`/g/${id}`);
    await expect(rows(ana.page)).toHaveCount(3);
  });

  test('to a group with no room for a new name still lets a listed one in', async ({
    page,
    account,
    group,
    sendOps,
  }) => {
    const ana = await account('Ana');
    const { id, path } = await group(ana, {
      name: 'Lakeside trip',
      seats: Array.from({ length: 149 }, (_, n) => `Person ${n + 100}`),
    });
    await page.goto(path);
    await button(page, "I'm not on the list").tap();
    const field = page.getByRole('textbox', { name: 'Your name' });
    await field.fill('Noor');
    await button(page, 'Join').tap();
    await expect(page.getByRole('alert')).toContainText('This group has no room for a new name.');
    await expect(field).toHaveValue('Noor');
    await joinAs(page, 'Person 100');
    // The WebKit of these tests writes 150 people to the phone in more than four seconds on Windows.
    await expect(rows(page).first()).toHaveText(/Person 100.*You/, { timeout: 15_000 });
    // What a guest then adds is refused in the words for a guest.
    const { results } = await sendOps(page.context(), [addSeat(id, 'Lee')]);
    expect(results).toMatchObject([{ status: 422, reason: 'seat_cap' }]);
  });
});

test.describe('a group that is not in use', () => {
  test.skip(() => project() !== 'iphone-webkit', 'one browser is enough');

  test('and was put away comes back only after a question', async ({ page }) => {
    const [g, secret, kim] = [newEntityId(clock, rng), 's'.repeat(22), newShortId(rng)];
    const joins: Join[] = [];
    const seats = [{ id: kim, name: 'Kim' }];
    const until = Date.UTC(2027, 2, 4, 12);
    await page.route('**/api/join/peek', (route: Route) =>
      route.fulfill({
        json: { deleted: true, restorable_until: until, name: 'Lakeside trip', seats },
      }),
    );
    await page.route('**/api/join', (route: Route) => {
      joins.push(route.request().postDataJSON() as Join);
      return route.fulfill({
        status: 409,
        contentType: 'application/problem+json',
        json: { code: 'busy' },
      });
    });
    await page.goto(`/g/${g}#${secret}`);
    await expect(
      page.getByText(
        /^.?Lakeside trip.? was put away because nobody used it\. You can bring it back until March 4, 2027\.$/,
      ),
    ).toBeVisible();
    await rows(page).getByRole('button', { name: 'Kim' }).tap();
    await expect(page.getByRole('dialog')).toContainText(
      /Bring back .*Lakeside trip.* and join as .*Kim/,
    );
    expect(joins).toEqual([]);
    await answer(page, 'Bring it back and join');
    await expect.poll(() => joins).toMatchObject([{ group: g, seat: kim, restore: true }]);
  });

  test('because it was deleted tells nobody that it was there', async ({
    page,
    account,
    group,
    sendOps,
  }) => {
    const ana = await account('Ana');
    const { id, path } = await group(ana, TRIP);
    await sendOps(ana.context, [{ ...base(id), k: 'group.delete', b: 1, ep: 1 }]);
    await page.goto(path);
    await expect(heading(page, "This link doesn't work anymore")).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Lakeside');
  });
});

test('a link is pasted into the app on the Home Screen', async ({ page, account, group }) => {
  test.skip(
    project() !== 'iphone-standalone',
    'only there does a tap on a link not lead into the app',
  );
  const { path, secret } = await group(await account('Ana'), TRIP);
  await page.goto('/');
  await button(page, 'Paste a link').tap();
  const field = page.getByRole('dialog').getByRole('textbox');
  await field.fill(`Join Lakeside trip on Pitchkin: ${ORIGIN}${path}`);
  await field.press('Enter');
  await expect(rows(page)).toHaveText(['Bo', 'Kim']);
  await expect(page.locator('main h1')).toBeFocused();
  expect(page.url()).not.toContain(secret);
  await expect(page.getByText('Home Screen').filter({ visible: true })).toHaveCount(0);
  await joinAs(page, 'Bo');
  await expect(rows(page)).toHaveText([/Bo.*You/, /Ana/, 'Kim']);
});
