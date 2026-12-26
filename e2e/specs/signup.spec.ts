import type { BrowserContext, CDPSession, Page } from '@playwright/test';
import { newEntityId, newShortId } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import { ORIGIN, PWNED_RANGE } from '../people';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { OWNER_INVITE, type Link } from '../stack';

// How somebody who was invited makes an account, on a phone's browser, with the real server and the sign-in
// emulator: from the link to the recovery codes, and what is left when the way there breaks off.

test.skip(
  () => !['iphone-webkit', 'iphone-chromium'].includes(test.info().project.name),
  'the two browsers of an iPhone are enough',
);

const PASSWORD = 'four words nobody knows';
const TITLE = "You're invited to Pitchkin";
const heading = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('heading', { level: 1, name, exact: true });
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
/** The bar of the tabs, which only somebody who is in has. */
const isIn = (page: Page): Promise<void> =>
  expect(page.getByRole('link', { name: 'Friends', exact: true })).toBeVisible();
const newEmail = (): string => `new-${newShortId(rng).toLowerCase()}@example.com`;

/** Waits until the server has said that the invite is good; the first request of a run may take its time. */
const opensInvite = (page: Page): Promise<void> =>
  expect(heading(page, TITLE)).toBeVisible({ timeout: 15_000 });

/** Fills in the form for an email and a password, and sends it. */
async function type(page: Page, email: string, password = PASSWORD): Promise<void> {
  await opensInvite(page);
  const other = button(page, 'Use an email and password instead');
  if (await other.isVisible()) await other.tap();
  await page.getByLabel('Your name').fill('Lee');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await button(page, 'Create account').tap();
}
/** Opens an invite and goes as far as the email. */
async function begin(page: Page, { path }: Link, email: string): Promise<void> {
  await page.goto(path);
  await opensInvite(page);
  await type(page, email);
  await expect(heading(page, 'Check your email')).toBeFocused();
}
/** Taps the link in the email, as the mail app of the phone does. */
async function confirm(context: BrowserContext, link: string): Promise<void> {
  const page = await context.newPage();
  await page.goto(link);
  await page.close();
}
const codesOf = async (page: Page): Promise<string[]> => {
  await expect(heading(page, 'Save your recovery codes')).toBeFocused();
  await expect(page.locator('ol li')).toHaveCount(10);
  return page.locator('ol li').allInnerTexts();
};
async function save(page: Page): Promise<void> {
  await page.getByRole('switch', { name: 'I saved them' }).tap();
  await button(page, 'Done').tap();
  await isIn(page);
  expect(new URL(page.url()).pathname).toBe('/');
}
/** Everything that a phone keeps, and what its address says. */
const keptOn = async (page: Page): Promise<string> =>
  JSON.stringify([(await page.context().storageState({ indexedDB: true })).origins, page.url()]);
/** What the phone keeps of a sign-up: nothing, once there is an account. */
const signupOn = async (page: Page): Promise<{ signup: unknown; settings: string }> => {
  const { origins } = await page.context().storageState({ indexedDB: true });
  type Database = { stores: { name: string; records: unknown[] }[] };
  const [db] = (origins[0] as unknown as { indexedDB: Database[] }).indexedDB;
  const records = (name: string): unknown =>
    db?.stores.find((store) => store.name === name)?.records;
  return { signup: records('signup'), settings: JSON.stringify(records('settings')) };
};
/** Loses the answer to a request that the server has answered. */
const loseAnswer = (page: Page, path: string): Promise<unknown> =>
  page.route(
    `**${path}`,
    async (route) => {
      // Without the cookie, which came with the answer.
      const { url, method, headers, body } = {
        ...{ url: route.request().url(), method: route.request().method() },
        ...{ headers: route.request().headers(), body: route.request().postData() },
      };
      await fetch(url, { method, headers: { ...headers, origin: ORIGIN }, body });
      await route.abort();
    },
    { times: 1 },
  );

/** Lets the server do its work and set the cookie, and loses the rest of the answer, once. */
const loseBody = (page: Page, path: string): Promise<unknown> =>
  page.route(
    `**${path}`,
    async (route) => {
      // The cookies of this answer go to the browser.
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );

test('somebody who was invited makes an account with an email and saves the codes @core', async ({
  invite,
  mailLink,
  open,
}) => {
  const link = await invite();
  const email = newEmail();
  const { page, context } = await open();
  const said: string[] = [];
  page.on('console', (message) => said.push(message.text()));
  await begin(page, link, email);
  await expect(page.getByText(`We sent a link to ${email}.`)).toBeVisible();
  await button(page, 'I tapped the link').tap();
  await expect(page.getByText(/^Not confirmed yet/)).toBeVisible();
  await confirm(context, await mailLink(email, 'VERIFY_EMAIL'));
  await button(page, 'I tapped the link').tap();
  const codes = await codesOf(page);
  // On paper stand the codes and what they are, and nothing to tap.
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByText('Pitchkin recovery codes for')).toBeVisible();
  await expect(page.locator('ol')).toBeVisible();
  await expect(button(page, 'Copy')).toBeHidden();
  await page.emulateMedia({ media: null });
  await save(page);
  const kept = await keptOn(page);
  expect(kept).toContain('outbox');
  for (const secret of [link.secret, PASSWORD, 'eyJ', ...codes]) {
    expect(kept).not.toContain(secret);
    expect(said.join()).not.toContain(secret);
  }
  const { signup, settings } = await signupOn(page);
  expect(signup).toEqual([]);
  expect(settings).not.toContain(link.id);

  // Each of them opens the account, just as it was shown.
  const other = (await open()).page;
  await other.goto('/signin');
  await button(other, 'Use a recovery code').tap();
  await other.getByLabel('Recovery code').fill(codes[3] ?? '');
  await button(other, 'Sign in').tap();
  await expect(other.getByText('You have used a recovery code.')).toBeVisible();

  // The invite is used, and the next person who opens it reads what that means.
  const third = (await open()).page;
  await third.goto(link.path);
  await expect(heading(third, 'This invite is used')).toBeVisible();
  await button(third, 'Sign in').tap();
  await expect(heading(third, 'Sign in')).toBeVisible();
});

test('a sign-up goes on after the page was closed, and asks for the password once', async ({
  invite,
  mailLink,
  open,
}) => {
  const email = newEmail();
  const { page, context } = await open();
  await begin(page, await invite(), email);
  await confirm(context, await mailLink(email, 'VERIFY_EMAIL'));
  await page.close();
  const next = await context.newPage();
  await next.goto('/');
  await button(next, 'Finish signing up').tap();
  await expect(heading(next, 'Check your email')).toBeVisible();
  await expect(button(next, 'Finish signing up')).toBeHidden();
  await next.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await button(next, 'I tapped the link').tap();
  await codesOf(next);
  await save(next);
});

test('after an answer that was lost the same email and password sign in', async ({
  invite,
  mailLink,
  open,
}) => {
  const email = newEmail();
  const { page, context } = await open();
  await begin(page, await invite(), email);
  await confirm(context, await mailLink(email, 'VERIFY_EMAIL'));
  await loseAnswer(page, '/api/auth/signup');
  await button(page, 'I tapped the link').tap();
  await button(page, 'Try again').tap();
  await expect(heading(page, 'Sign in to go on')).toBeVisible();
  await button(page, 'Sign in').tap();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await button(page, 'Sign in').tap();
  await expect(page.getByText(/^You may not have your recovery codes/)).toBeVisible();
  await button(page, 'Not now').or(button(page, 'Continue')).tap();
  await isIn(page);
  expect(await signupOn(page)).toMatchObject({ signup: [] });
  await page.reload();
  await isIn(page);
  await expect(page.getByText(/^You may not have/)).toBeHidden();
});

for (const how of ['tries again', 'opens the page again'])
  test(`who is in without having seen the codes hears of it at once (${how})`, async ({
    invite,
    mailLink,
    open,
  }) => {
    const email = newEmail();
    const { page, context } = await open();
    await begin(page, await invite(), email);
    await confirm(context, await mailLink(email, 'VERIFY_EMAIL'));
    await loseBody(page, '/api/auth/signup');
    await button(page, 'I tapped the link').tap();
    await expect(button(page, 'Try again')).toBeVisible();
    if (how === 'tries again') {
      await button(page, 'Try again').tap();
      await expect(heading(page, "You're already signed in")).toBeVisible();
    } else await page.goto('/');
    await expect(page.getByText(/^You may not have your recovery codes/)).toBeVisible();
    if (how === 'tries again') await button(page, 'Go to your groups').tap();
    await isIn(page);
  });

test('a password that is short or has leaked makes no login', async ({ invite, open }) => {
  const email = newEmail();
  const { page } = await open();
  await page.goto((await invite()).path);
  await type(page, email, 'fourteen chars');
  await expect(page.getByText(/^That password is too short/)).toBeVisible();
  const sum = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(PASSWORD));
  const range = `${Buffer.from(sum).toString('hex').toUpperCase().slice(5)}:7`;
  await page.route(`**${PWNED_RANGE}`, (route) => route.fulfill({ json: { range } }));
  await type(page, email);
  await expect(page.getByText(/^This password has shown up in a data breach/)).toBeVisible();
  await page.unroute(`**${PWNED_RANGE}`);
  await page.getByLabel('Password', { exact: true }).fill('four other words for it');
  await button(page, 'Create account').tap();
  // Were there a login already, it would have another password.
  await expect(heading(page, 'Check your email')).toBeVisible();
});

/** Puts a change of the guest who is here into the queue, as the form of a screen will. */
async function leaveUnsent(page: Page, g: string, name: string): Promise<void> {
  const op = {
    ...{ id: newEntityId(clock, rng), g, at: clock.now(), k: 'seat.add' },
    ...{ e: newShortId(rng), s: { name, st: 'active' } },
  };
  await page.evaluate(async (op) => {
    const [{ name = '' } = {}] = await indexedDB.databases();
    const db = await new Promise<IDBDatabase>((done) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => done(request.result);
    });
    const store = db.transaction(['outbox', 'meta'], 'readwrite');
    const read = store.objectStore('meta').getAll();
    const [meta] = (await new Promise((done) => (read.onsuccess = () => done(read.result)))) as {
      value: { identity: { tag: string; account: null } };
    }[];
    if (meta === undefined) throw new Error('nobody is here');
    const by = { ...meta.value.identity, seat: null };
    const item = { id: op.id, n: 1, g: op.g, op, weight: 1, by };
    store.objectStore('outbox').add({ ...item, queuedAt: 1, tries: 0, reason: null });
    await new Promise((done) => (store.oncomplete = done));
    db.close();
  }, op);
}
const waiting = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const [{ name = '' } = {}] = await indexedDB.databases();
    const db = await new Promise<IDBDatabase>((done) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => done(request.result);
    });
    const request = db.transaction('outbox').objectStore('outbox').count();
    const count = await new Promise<number>((done) => {
      request.onsuccess = () => done(request.result);
    });
    db.close();
    return count;
  });

test('what a guest left goes only with a yes, and only when there is an account', async ({
  account,
  group,
  guest,
  invite,
  mailLink,
}) => {
  const ana = await account('Ana');
  const { id, path } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const { page, context } = await guest(path, 'Bo');
  await page.goto('/');
  // The first list comes after three requests, which takes its time on a busy computer.
  const trip = page.getByRole('link', { name: 'Lakeside trip' });
  await expect(trip).toBeVisible({ timeout: 15_000 });
  await leaveUnsent(page, id, 'Kim Kowalski');
  await context.clearCookies();
  await page.reload();
  await expect(button(page, "Open the group's link again")).toBeVisible();

  const email = newEmail();
  const title = page.getByRole('heading', { name: '1 change was made as a guest' });
  const yes = button(page, 'Sign up and remove it');
  await page.goto((await invite()).path);
  await type(page, email);
  await expect(title).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('Kim');
  await yes.click({ delay: 500 });
  await expect(heading(page, 'Check your email')).toBeVisible();
  // The yes is nowhere but in this page, so the next one asks again.
  await page.goto('/');
  await button(page, 'Finish signing up').tap();
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await button(page, 'I tapped the link').tap();
  await expect(title).toBeVisible();
  await expect
    .poll(async () => {
      if (await yes.isVisible()) await yes.tap();
      return title.isVisible();
    })
    .toBe(false);
  await expect(page.getByText(/^Not confirmed yet/)).toBeVisible();
  expect(await waiting(page)).toBe(1);
  await confirm(context, await mailLink(email, 'VERIFY_EMAIL'));
  await button(page, 'I tapped the link').tap();
  await codesOf(page);
  expect(await waiting(page)).toBe(0);
  await save(page);
});

/** Puts the message with an invite into the open sheet, until its screen is there. */
async function paste(page: Page, { path }: Link): Promise<void> {
  await page.getByRole('textbox', { name: 'Link' }).fill(`Hi! ${ORIGIN}${path} See you.`);
  await expect
    .poll(async () => {
      const open = page.locator('dialog[open]').getByRole('button', { name: 'Open' });
      if (await open.isVisible()) await open.tap();
      return heading(page, TITLE).isVisible();
    })
    .toBe(true);
}

test('an invite that was cut off gives way to the whole one', async ({ invite, open }) => {
  const { page } = await open();
  await page.goto((await invite()).path.slice(0, -4));
  await expect(heading(page, 'Open the invite link again')).toBeVisible();
  await button(page, 'Paste the invite link').tap();
  await paste(page, await invite());
  await expect(page.getByLabel('Your name')).toBeEditable();
});

test('the way back from the codes asks first', async ({ invite, mailLink, open }) => {
  const email = newEmail();
  const { page, context } = await open();
  // A link that is pasted opens inside the page, so there is a way back.
  await page.goto('/');
  await button(page, 'Paste a group link').tap();
  await paste(page, await invite());
  await type(page, email);
  await expect(heading(page, 'Check your email')).toBeVisible();
  await confirm(context, await mailLink(email, 'VERIFY_EMAIL'));
  await button(page, 'I tapped the link').tap();
  const codes = await codesOf(page);
  const { pathname } = new URL(page.url());
  await page.goBack().catch(() => null);
  await expect(page.getByText('Your recovery codes are shown only here')).toBeVisible();
  await expect
    .poll(async () => {
      const stay = button(page, 'Stay here');
      if (await stay.isVisible()) await stay.tap();
      return stay.isVisible();
    })
    .toBe(false);
  expect(new URL(page.url()).pathname).toBe(pathname);
  expect(await page.locator('ol li').allInnerTexts()).toEqual(codes);
  await save(page);
});

test.describe('a passkey', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium can play the phone');

  /** Gives the browser a phone's place for passkeys, which answers by itself, but never below a field. */
  async function withPhone(page: Page): Promise<CDPSession> {
    await page.addInitScript(() => {
      PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        ...({ protocol: 'ctap2', transport: 'internal' } as const),
        ...{ hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
        automaticPresenceSimulation: true,
      },
    });
    return cdp;
  }
  const make = async (page: Page, { path }: Link): Promise<void> => {
    await page.goto(path);
    await page.getByLabel('Your name').fill('Lee');
    await button(page, 'Create a passkey').tap();
  };

  test('that was made signs in when the answer was lost, and the codes are spoken of once', async ({
    invite,
    open,
  }) => {
    const { page } = await open();
    await withPhone(page);
    const link = await invite();
    await loseAnswer(page, '/api/auth/passkey/verify');
    await make(page, link);
    await expect(heading(page, 'Sign in to go on')).toBeVisible();
    // Who opens the link once more reads the same.
    await page.goto('/');
    await page.goto(link.path);
    await expect(page.getByText(/Sign in with the passkey you just made\.$/)).toBeVisible();
    await button(page, 'Sign in').tap();
    await button(page, 'Use a passkey').tap();
    await expect(page.getByText(/^You may not have your recovery codes/)).toBeVisible();
    await button(page, 'Continue').tap();
    await isIn(page);
    await page.reload();
    await isIn(page);
    await expect(page.getByText(/^You may not have/)).toBeHidden();
  });

  test('that was made says at once that nobody saw the codes when only the session arrived', async ({
    invite,
    open,
  }) => {
    const { page } = await open();
    await withPhone(page);
    await loseBody(page, '/api/auth/passkey/verify');
    await make(page, await invite());
    await expect(heading(page, "You're already signed in")).toBeVisible();
    await expect(page.getByText(/^You may not have your recovery codes/)).toBeVisible();
    await page.goto('/');
    await isIn(page);
  });

  test('makes an account, and whoever closes the page before the codes are saved hears of it', async ({
    invite,
    open,
  }) => {
    const { page, context } = await open();
    await withPhone(page);
    await make(page, await invite());
    await codesOf(page);
    // Another tab opens while they are on the screen, and says nothing yet.
    const other = await context.newPage();
    await other.goto('/');
    await isIn(other);
    await expect(other.getByText(/^You may not have/)).toBeHidden();
    await page.close({ runBeforeUnload: false });
    await expect(other.getByText(/^You may not have your recovery codes/)).toBeVisible();
  });

  test.describe('of the owner', () => {
    // The first link works once in the life of a server.
    test.describe.configure({ retries: 0 });

    test('makes the first account', async ({ open }) => {
      const { page } = await open();
      await withPhone(page);
      await page.goto(OWNER_INVITE.path);
      await opensInvite(page);
      await expect(button(page, 'Use an email and password instead')).toBeHidden();
      await page.getByLabel('Your name').fill('Lee');
      await button(page, 'Create a passkey').tap();
      await codesOf(page);
      await save(page);
      expect(await keptOn(page)).not.toContain(OWNER_INVITE.secret);
    });
  });
});
