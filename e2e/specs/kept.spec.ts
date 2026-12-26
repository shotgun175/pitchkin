import type { Page } from '@playwright/test';
import {
  newEntityId,
  type BootstrapReply,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import type { People, Phone } from '../people';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import type { Link } from '../stack';

// What a guest typed without a network, and what becomes of it when their session is over and they come back.

const project = (): string => test.info().project.name;
test.skip(
  () => !['iphone-webkit', 'iphone-chromium'].includes(project()),
  'two engines are enough',
);

const FIRST_TIME = { timeout: 15_000 };
const TRIP = { name: 'Lakeside trip', seats: ['Bo', 'Kim'] };
const rows = (page: Page): ReturnType<Page['locator']> => page.locator('main li');
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
/** Answers in the sheet. A sheet that has just opened is deaf to a tap, but not to a key. */
const answer = (page: Page, name: string): Promise<void> =>
  page.getByRole('dialog').getByRole('button', { name, exact: true }).press('Enter');
const pick = (page: Page, name: string): Promise<void> =>
  rows(page).getByRole('button', { name }).tap();
const comeBack = (page: Page): Promise<void> =>
  page.evaluate(() => void dispatchEvent(new Event('online')));

/** Adds people on the screen of a group. */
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

/** Ends the session of a phone, as when the server has forgotten it. */
async function endSession({ context, page }: Phone): Promise<void> {
  await page.route('**/api/sync', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/problem+json',
      json: { code: 'signed_out' },
    }),
  );
  await context.clearCookies();
  await context.setOffline(false);
  await comeBack(page);
  await expect(page.locator('[data-banner="expired"]')).toBeVisible();
  await page.unroute('**/api/sync');
}

/** A guest of a group as Kim, who adds Lee and Mia without a network and is signed out then. */
async function kept(people: Pick<People, 'guest'>, path: string): Promise<Phone> {
  const phone = await people.guest(path, 'Kim');
  const { page, context } = phone;
  await page.goto(path.split('#')[0] ?? '');
  await expect(rows(page)).toHaveCount(3, FIRST_TIME);
  await context.setOffline(true);
  await add(page, 'Lee', 'Mia');
  await endSession(phone);
  return phone;
}

/** The names of a group, as another phone reads them from the server. */
async function namesOf(
  people: Pick<People, 'api'>,
  { context }: Phone,
  link: Link,
): Promise<string[]> {
  const ask: SyncRequest = {
    ...{ tag: null, account: null, cursors: {}, account_seq: null, account_rev: null },
    ...{ client_version: '1.0.0', ops: [], diag: null },
  };
  const { groups } = (await (
    await people.api(context, 'POST', '/api/sync', ask)
  ).json()) as SyncReply;
  expect(groups.map(({ g }) => g)).toContain(link.id);
  const page = await people.api(context, 'GET', `/api/groups/${link.id}/bootstrap`);
  const { first } = (await page.json()) as BootstrapReply;
  return (first?.seats ?? []).flatMap(({ name, st }) => (st === 'active' ? [name] : [])).sort();
}

test('changes of a guest wait for the same name, and arrive once', async ({ people }) => {
  const ana = await people.account('Ana');
  const link = await people.group(ana, TRIP);
  const { page } = await kept(people, link.path);
  await page.goto(link.path);
  await expect(rows(page).first()).toHaveText(
    /Kim.*You, last time.*2 changes are waiting for this name\./,
  );
  await pick(page, 'Kim');
  await answer(page, 'Join as Kim');
  await expect(rows(page)).toHaveCount(5, FIRST_TIME);
  await expect.poll(() => namesOf(people, ana, link)).toEqual(['Ana', 'Bo', 'Kim', 'Lee', 'Mia']);
});

test('changes of a guest go with the name only after a question', async ({ people }) => {
  const ana = await people.account('Ana');
  const link = await people.group(ana, TRIP);
  const { page } = await kept(people, link.path);
  await page.goto(link.path);
  await pick(page, 'Bo');
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('2 changes were made as Kim and never sent.');
  await answer(page, 'Join as Bo and remove them');
  await expect(rows(page).first()).toHaveText(/Bo.*You/, FIRST_TIME);
  await comeBack(page);
  await expect(rows(page)).toHaveCount(3);
  expect(await namesOf(people, ana, link)).toEqual(['Ana', 'Bo', 'Kim']);
  await expect(page.locator('[data-banner="discarded"]')).toHaveCount(0);
});

test('a new name asks the same, and a join that fails keeps them', async ({ people }) => {
  const ana = await people.account('Ana');
  const link = await people.group(ana, TRIP);
  const { page } = await kept(people, link.path);
  await page.goto(link.path);
  await button(page, "I'm not on the list").tap();
  await page.getByRole('textbox', { name: 'Your name' }).fill('Noor');
  await button(page, 'Join').tap();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('2 changes were made as Kim and never sent.');
  await page.route('**/api/join', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/problem+json',
      json: { code: 'busy' },
    }),
  );
  await answer(page, 'Join as Noor and remove them');
  await expect(sheet).toContainText("That didn't go through.");
  await page.unroute('**/api/join');
  await page.keyboard.press('Escape');
  await expect(rows(page).first()).toHaveText(/2 changes are waiting for this name\./);
  await pick(page, 'Kim');
  await answer(page, 'Join as Kim');
  await expect
    .poll(() => namesOf(people, ana, link), FIRST_TIME)
    .toEqual(['Ana', 'Bo', 'Kim', 'Lee', 'Mia']);
});

test('another group takes none of them, and they arrive once the guest is back', async ({
  people,
}) => {
  const ana = await people.account('Ana');
  const link = await people.group(ana, TRIP);
  const other = await people.group(ana, { name: 'Book club', seats: ['Kim'] });
  const { page } = await kept(people, link.path);
  await page.goto(other.path);
  await pick(page, 'Kim');
  await expect(page.getByRole('dialog')).not.toContainText('change');
  await answer(page, 'Join as Kim');
  await expect(rows(page)).toHaveCount(2, FIRST_TIME);
  expect(await namesOf(people, ana, link)).toEqual(['Ana', 'Bo', 'Kim']);
  await page.goto(link.path);
  await pick(page, 'Kim');
  await answer(page, 'Join as Kim');
  await expect
    .poll(() => namesOf(people, ana, link), FIRST_TIME)
    .toEqual(['Ana', 'Bo', 'Kim', 'Lee', 'Mia']);
  expect(await namesOf(people, ana, other)).toEqual(['Ana', 'Kim']);
});

test('a guest whose place ended with the link is asked too', async ({ people }) => {
  const ana = await people.account('Ana');
  const link = await people.group(ana, TRIP);
  const { page, context } = await people.guest(link.path, 'Kim');
  await page.goto(`/g/${link.id}`);
  await expect(rows(page)).toHaveCount(3, FIRST_TIME);
  await context.setOffline(true);
  await add(page, 'Lee');
  const to = 'n'.repeat(22);
  await people.sendOps(ana.context, [
    {
      ...{ id: newEntityId(clock, rng), g: link.id, at: clock.now() },
      ...{ k: 'link.reset', link: { from: link.secret, to } },
    },
  ]);
  await context.setOffline(false);
  await comeBack(page);
  await page.goto(`/g/${link.id}#${to}`);
  await pick(page, 'Bo');
  await expect(page.getByRole('dialog')).toContainText('1 change was made as Kim and never sent.');
  await answer(page, 'Join as Kim');
  await expect
    .poll(() => namesOf(people, ana, link), FIRST_TIME)
    .toEqual(['Ana', 'Bo', 'Kim', 'Lee']);
});

test('the link leads back to the names when the session has ended without a word', async ({
  people,
}) => {
  const ana = await people.account('Ana');
  const link = await people.group(ana, TRIP);
  const { page, context } = await people.guest(link.path, 'Kim');
  await page.goto(`/g/${link.id}`);
  await expect(rows(page)).toHaveCount(3, FIRST_TIME);
  await page.goto('about:blank');
  await context.clearCookies();
  await page.goto(link.path);
  await expect(rows(page)).toHaveText(['Bo', 'Kim'], FIRST_TIME);
  await pick(page, 'Kim');
  await answer(page, 'Join as Kim');
  await expect(rows(page).first()).toHaveText(/Kim.*You/, FIRST_TIME);
});

test('a join whose answer was lost leaves one new name', async ({ people, open }) => {
  const ana = await people.account('Ana');
  const link = await people.group(ana, TRIP);
  const { page } = await open();
  await page.goto(link.path);
  let isLost = true;
  await page.route('**/api/join', async (route) => {
    if (!isLost) return route.continue();
    isLost = false;
    // The server does its work, and the phone hears nothing of it, not even its cookie.
    const { url, body } = { url: route.request().url(), body: route.request().postData() ?? '' };
    const { context } = await open();
    const answered = await context.request.post(url, {
      headers: { Origin: new URL(url).origin, 'Content-Type': 'application/json' },
      data: body,
    });
    expect(answered.ok()).toBe(true);
    return route.abort();
  });
  await button(page, "I'm not on the list").tap();
  await page.getByRole('textbox', { name: 'Your name' }).fill('Noor');
  await button(page, 'Join').tap();
  await expect(page.getByRole('alert')).toHaveText('You may have joined already. Try again.');
  await button(page, 'Try again').tap();
  await expect(rows(page).first()).toHaveText(/Noor.*You/, FIRST_TIME);
  expect(await namesOf(people, ana, link)).toEqual(['Ana', 'Bo', 'Kim', 'Noor']);
});

test('a name that somebody claimed meanwhile leaves the text to copy', async ({ people }) => {
  const ana = await people.account('Ana');
  const link = await people.group(ana, TRIP);
  const { page } = await kept(people, link.path);
  await page.route('**/api/join/peek', async (route) => {
    const answered = await route.fetch();
    const body = (await answered.json()) as { name: string; seats: { name: string }[] };
    const seats = body.seats.filter(({ name }) => name !== 'Kim');
    return route.fulfill({ response: answered, json: { ...body, seats } });
  });
  await page.goto(link.path);
  await expect(
    page.getByText("The name your 2 unsent changes were made under isn't free anymore."),
  ).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  });
  await button(page, 'Copy as text').tap();
  await expect(page.locator('main .text')).toHaveText(
    'Lakeside trip:\nNew person: Lee\nNew person: Mia',
    { useInnerText: true },
  );
});
