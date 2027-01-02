import type { CDPSession, Page } from '@playwright/test';
import type { PhoneOp, SignupReply, SyncReply } from '@pitchkin/engine';
import { newEntityId, newShortId } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import { makeLogin, type Phone } from '../people';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';

// Every way to sign in, on a phone's browser, with the real server and the sign-in emulator.

test.skip(
  () => !['iphone-webkit', 'iphone-chromium'].includes(test.info().project.name),
  'the two browsers of an iPhone are enough',
);

const WRONG = "That email and password don't match.";
const heading = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('heading', { level: 1, name, exact: true });
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
/** The bar of the tabs, which only somebody who is in has. */
const isIn = (page: Page): Promise<void> =>
  expect(page.getByRole('link', { name: 'Friends', exact: true })).toBeVisible();

/** Types an email and a password into the screen, and sends them. */
async function type(page: Page, email: string, password: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await button(page, 'Sign in').tap();
}
/** Goes past the offer of a passkey, which a browser makes that can keep one. */
async function notNow(page: Page): Promise<void> {
  const later = button(page, 'Not now');
  await expect(later.or(page.getByRole('link', { name: 'Friends', exact: true }))).toBeVisible();
  if (await later.isVisible()) await later.tap();
}
/** Goes back once, as the phone does, and says which paths that led to. */
async function goBack(page: Page): Promise<string[]> {
  const paths: string[] = [];
  page.on('framenavigated', (frame) => paths.push(new URL(frame.url()).pathname));
  await page.goBack();
  await isIn(page);
  return paths;
}
async function signIn(page: Page, who: { email: string; password: string }): Promise<void> {
  await page.goto('/signin');
  await type(page, who.email, who.password);
  await notNow(page);
  await isIn(page);
}

test('a person signs in with their password, and nothing of it stays on the phone [account.signin]', async ({
  account,
  open,
}) => {
  const ana = await account('Ana');
  const { page, context } = await open();
  const said: string[] = [];
  page.on('console', (message) => said.push(message.text()));
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).tap();
  await expect(heading(page, 'Sign in')).toBeFocused();
  await type(page, ana.email, ana.password);
  await notNow(page);
  await isIn(page);
  expect(new URL(page.url()).pathname).toBe('/');
  const { cookies, origins } = await context.storageState({ indexedDB: true });
  const kept = JSON.stringify([origins, page.url(), said]);
  expect(kept).toContain('outbox');
  expect(kept).not.toContain(ana.password);
  // A token of the sign-in service begins so.
  expect(kept).not.toContain('eyJ');
  // The cookies are the server's, and nothing in the page can read them.
  expect(cookies.filter(({ httpOnly }) => !httpOnly)).toEqual([]);
  // Whoever goes back does not meet the form.
  expect(await goBack(page)).toEqual(['/']);
});

test('a wrong password and an unknown email get the same answer', async ({ account, page }) => {
  const ana = await account('Ana');
  await page.goto('/signin');
  const seen: string[] = [];
  for (const email of [ana.email, 'nobody-knows@example.com']) {
    await type(page, email, 'four words that are wrong');
    await expect(page.getByText(WRONG)).toBeVisible();
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
    seen.push(await page.locator('main').innerText());
  }
  expect(new Set(seen).size).toBe(1);
  expect(new URL(page.url()).pathname).toBe('/signin');
});

/** Puts a change into the queue of a phone that was not sent, as the form of a screen will. */
async function leaveUnsent(page: Page, op: PhoneOp): Promise<void> {
  await page.evaluate(async (op) => {
    const [{ name = '' } = {}] = await indexedDB.databases();
    const db = await new Promise<IDBDatabase>((done, fail) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => done(request.result);
      request.onerror = () => fail(new Error('not opened'));
    });
    const store = db.transaction(['outbox', 'meta'], 'readwrite');
    const read = <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise((done) => (request.onsuccess = () => done(request.result)));
    const [meta] = (await read(store.objectStore('meta').getAll())) as {
      value: { identity: { tag: string; account: string } };
    }[];
    if (meta === undefined) throw new Error('nobody is here');
    const by = { ...meta.value.identity, seat: null };
    const item = { id: op.id, n: 1, g: op.g, op, weight: 1, by };
    store.objectStore('outbox').add({ ...item, queuedAt: 1, tries: 0, reason: null });
    await new Promise((done) => (store.oncomplete = done));
    db.close();
  }, op);
}
/** Counts what is in the tables of the database of a phone. */
const rows = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(async () => {
    const [{ name = '' } = {}] = await indexedDB.databases();
    const db = await new Promise<IDBDatabase>((done) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => done(request.result);
    });
    const counts: Record<string, number> = {};
    for (const table of ['groups', 'seats', 'entities', 'ops', 'outbox']) {
      const request = db.transaction(table).objectStore(table).count();
      counts[table] = await new Promise((done) => (request.onsuccess = () => done(request.result)));
    }
    db.close();
    return counts;
  });

test('a new password signs the other phones out, and leaves them what was not sent', async ({
  account,
  group,
  open,
  mailLink,
}) => {
  const ana = await account('Ana');
  const { id } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  await ana.page.goto('/');
  await expect(ana.page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();

  const { page } = await open();
  await page.goto('/signin');
  await page.getByLabel('Email').fill(ana.email);
  await button(page, 'Forgot your password?').tap();
  await button(page, 'Send the link').tap();
  await expect(heading(page, 'Check your email')).toBeFocused();
  // The page of the emulator takes the new password in its address, and answers with a text.
  const password = 'four other words for it';
  const link = new URL(await mailLink(ana.email, 'PASSWORD_RESET'));
  link.searchParams.set('newPassword', password);
  await page.goto(link.href);
  await signIn(page, { email: ana.email, password });
  await expect(page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();

  const seat = { name: 'Kim', st: 'active' } as const;
  await leaveUnsent(ana.page, {
    ...{ id: newEntityId(clock, rng), g: id, at: clock.now() },
    ...{ k: 'seat.add', e: newShortId(rng), s: seat },
  });
  await ana.page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(heading(ana.page, 'Pitchkin')).toBeVisible();
  await expect
    .poll(() => rows(ana.page))
    .toEqual({ groups: 0, seats: 0, entities: 0, ops: 0, outbox: 1 });
  // The old password opens nothing any more.
  await ana.page.goto('/signin');
  await type(ana.page, ana.email, ana.password);
  await expect(ana.page.getByText(WRONG)).toBeVisible();
});

test('a recovery code signs in once', async ({ invite, api, open }) => {
  const email = `codes-${newShortId(rng)}@example.com`;
  const idToken = await makeLogin(email, 'four words for the codes');
  const { id, secret } = await invite();
  const first = await open();
  const signup = await api(first.context, 'POST', '/api/auth/signup', {
    ...{ invite: { id, secret }, idToken, displayName: 'Ana', locale: 'en' },
  });
  const { codes } = (await signup.json()) as SignupReply;
  const use = async (page: Page): Promise<void> => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Sign in' }).tap();
    await button(page, 'Use a recovery code').tap();
    // The phone's Back leads to the other ways, and not out of the screen.
    await expect(heading(page, 'Use a recovery code')).toBeFocused();
    await page.goBack();
    await expect(heading(page, 'Sign in')).toBeFocused();
    await button(page, 'Use a recovery code').tap();
    await page.getByLabel('Recovery code').fill(` ${(codes[0] ?? '').toLowerCase()} `);
    await button(page, 'Sign in').tap();
  };
  const { page } = await open();
  await use(page);
  await expect(page.getByText('You have used a recovery code.')).toBeVisible();
  await button(page, 'Not now').or(button(page, 'Continue')).tap();
  await isIn(page);
  expect(await goBack(page)).toEqual(['/']);
  const other = await open();
  await use(other.page);
  await expect(other.page.getByText("That code didn't work. Codes work once each.")).toBeVisible();
  await expect(other.page.getByLabel('Recovery code')).toHaveValue('');
});

test.describe('a passkey', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium can play the phone');

  /** Gives the browser a phone's place for passkeys, which answers by itself. */
  async function withPhone(page: Page): Promise<{ cdp: CDPSession; authenticatorId: string }> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        ...({ protocol: 'ctap2', transport: 'internal' } as const),
        ...{ hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
        automaticPresenceSimulation: true,
      },
    });
    return { cdp, authenticatorId };
  }

  /** Signs in with the password, adds a passkey, and lets the session end. */
  async function withPasskey(
    { page, context }: Phone,
    who: { email: string; password: string },
  ): Promise<Awaited<ReturnType<typeof withPhone>>> {
    const { cdp, authenticatorId } = await withPhone(page);
    await page.goto('/signin');
    await type(page, who.email, who.password);
    await expect(heading(page, "You're signed in")).toBeFocused();
    await button(page, 'Add a passkey').tap();
    await isIn(page);
    const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    expect(credentials).toHaveLength(1);
    await context.clearCookies();
    return { cdp, authenticatorId };
  }

  test('is offered below the field for the email, and signs in when it is picked there', async ({
    account,
    open,
  }) => {
    const phone = await open();
    await withPasskey(phone, await account('Ana'));
    await phone.page.goto('/');
    await phone.page.getByRole('link', { name: 'Sign in' }).tap();
    // This phone picks it by itself, so nobody taps anything.
    await isIn(phone.page);
  });

  test('is added after a sign-in, and signs in the next time', async ({ account, open }) => {
    const phone = await open();
    const { page } = phone;
    // This phone would pick a passkey below the field by itself, before anybody can tap the button.
    await page.addInitScript(() => {
      PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
    });
    const { cdp, authenticatorId } = await withPasskey(phone, await account('Ana'));
    // A person who closes the prompt hears nothing, and can try again.
    await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
    await page.goto('/');
    await page.getByRole('link', { name: 'Sign in' }).tap();
    // The button is idle before the tap as well, so what the tap asks for has to be there first.
    const asked = page.waitForResponse('**/api/auth/passkey/options');
    await button(page, 'Use a passkey').tap();
    await asked;
    await expect(button(page, 'Use a passkey')).not.toHaveAttribute('aria-busy');
    await expect(page.locator('main [role="alert"]')).toBeHidden();
    await expect(heading(page, 'Sign in')).toBeVisible();

    await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true });
    await button(page, 'Use a passkey').tap();
    // Whoever has a passkey is not offered another one.
    await isIn(page);
    await expect(button(page, 'Not now')).toBeHidden();
  });
});

test('a login without an account can be removed', async ({ page }) => {
  const email = `nobody-${newShortId(rng)}@example.com`;
  const password = 'four words for nothing';
  await makeLogin(email, password);
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).tap();
  await type(page, email, password);
  await expect(heading(page, 'No account yet')).toBeFocused();
  await page.goBack();
  await expect(heading(page, 'Sign in')).toBeFocused();
  await type(page, email, password);
  await expect(heading(page, 'No account yet')).toBeFocused();
  await expect(button(page, 'I have an invite link')).toBeVisible();
  await button(page, 'Remove the login').tap();
  await expect(page.getByText('The login is removed.')).toBeVisible();
  await type(page, email, password);
  await expect(page.getByText(WRONG)).toBeVisible();
  // One entry was the login's, and it is gone.
  await page.goBack();
  await expect(heading(page, 'Pitchkin')).toBeVisible();
});

test('a guest who signs in to an account with a name in the group has the group under that name', async ({
  account,
  group,
  guest,
  sendOps,
}) => {
  const ana = await account('Ana');
  const { id, path } = await group(ana, { name: 'Lakeside trip', seats: ['Bo'] });
  const own = (await sendOps(ana.context, [])).groups;
  const bo = await guest(path, 'Bo');
  await bo.page.goto('/');
  await expect(bo.page.getByRole('link', { name: 'Lakeside trip' })).toBeVisible();
  expect((await sendOps(bo.context, [])).groups[0]?.via).toBe('guest');
  await signIn(bo.page, ana);
  await expect(bo.page.getByRole('link', { name: 'Lakeside trip' })).toContainText('2 people');
  const mine = (groups: SyncReply['groups']): unknown =>
    groups.map(({ g, seat, via }) => ({ g, seat, via }));
  const { groups } = await sendOps(bo.context, []);
  expect(mine(groups)).toEqual(mine(own));
  expect(groups).toMatchObject([{ g: id, via: 'account' }]);
});
