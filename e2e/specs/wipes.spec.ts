import type { BrowserContext, Page } from '@playwright/test';
import { newEntityId, type SyncRequest } from '@pitchkin/engine';
import { test } from '../fixtures';
import { askStack, startFront, type Answer } from '../front';
import type { People, Phone } from '../people';
import { expect } from '../patient';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { hasWorker } from '../queue';
import type { Link } from '../stack';
import { countsOf, NOTHING, storedOn, type Stored } from '../stored';
import { buildOf } from '../two-builds';

// What is left on a phone after a sign-out, however it came about: nothing of the person, looked for in every
// place where a page can keep something, by a page that is not the app.

test.skip(
  () => !['iphone-webkit', 'iphone-chromium'].includes(test.info().project.name),
  'the two browsers of an iPhone are enough',
);
// A sign-out may wait eight seconds for its answer, and a round comes seconds after the last one.
test.setTimeout(90_000);

/** The only note that a sign-out leaves which the server has not heard of. */
const MARKER = 'pending_signout';
const SESSION = /pk_s$/;
/** What a phone that was emptied holds without a network, until the server hears of it. */
const ONLY_MARKER: Stored = { ...NOTHING, local: [MARKER] };

/** What the sync knows on a phone where nobody was. */
const EMPTY = {
  ...{
    identity: null,
    accountSeq: 0,
    accountRev: 0,
    config: null,
    set: null,
    nextAt: 0,
    backoff: 0,
  },
  ...{ refresh: null, discarded: 0, wiped: false, asked: false, listed: false },
};

/** The app at an address of its own, where a test decides what comes from the server. */
type Site = {
  origin: string;
  /** Has the first page come as one of no app, which stores nothing and does not start anything. */
  isBare: boolean;
  /** Takes the headers from the answers that tell the browser to empty itself. */
  isSilent: boolean;
  /** The path whose answers never come, after the server has done what was asked. */
  held: string | null;
  /** The path at whose answers the connection breaks. */
  cut: string | null;
  /** What was asked of the API: the method and the path, and how many changes came along. */
  asked: { what: string; ops: number }[];
};

/** Starts a site, and stops it after the work. */
async function withSite(work: (site: Site) => Promise<void>): Promise<void> {
  const site: Site = {
    origin: '',
    isBare: false,
    isSilent: false,
    held: null,
    cut: null,
    asked: [],
  };
  const never = new Promise<never>(() => undefined);
  const { origin, stop } = await startFront(async (request, body): Promise<Answer> => {
    const { method = '', url = '' } = request;
    if (site.isBare && url === '/' && request.headers['sec-fetch-dest'] !== 'empty')
      return {
        status: 200,
        headers: { 'content-type': 'text/html', 'cache-control': 'no-store' },
        body: Buffer.from('<!doctype html><title>Bare</title><p>Nothing here</p>'),
      };
    if (url.startsWith('/api/')) {
      const ops = url === '/api/sync' ? (JSON.parse(body.toString()) as SyncRequest).ops.length : 0;
      site.asked.push({ what: `${method} ${url}`, ops });
    }
    const answer = await askStack(request, body);
    if (url === site.held) return never;
    if (url === site.cut) throw new Error('cut off');
    if (site.isSilent) delete answer.headers['clear-site-data'];
    return answer;
  });
  site.origin = origin;
  try {
    await work(site);
  } finally {
    stop();
  }
}

const link = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('link', { name, exact: true });
const button = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });
const people = (page: Page): ReturnType<Page['locator']> => page.locator('main li');
const comeBack = (page: Page): Promise<void> =>
  page.evaluate(() => void dispatchEvent(new Event('online')));

const TRIP = 'Lakeside trip';
type Owner = Awaited<ReturnType<People['account']>>;

/** Opens a group on a phone, so that it has all of it, in a page that the service worker gave. */
async function openGroup(page: Page, site: Site, name: string, count: number): Promise<void> {
  await page.goto(site.origin);
  await link(page, name).or(page.getByRole('link', { name })).first().tap();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
  await expect(people(page)).toHaveCount(count);
  await hasWorker(page);
  // Until now the page takes its files from the server, which is not there without a network.
  await page.reload();
  await expect(people(page)).toHaveCount(count);
}

/** Ana, with a group that is open on her phone. */
async function anaAt(
  site: Site,
  { account, group }: Pick<People, 'account' | 'group'>,
): Promise<{ ana: Owner; trip: Link }> {
  const ana = await account('Ana');
  const trip = await group(ana, { name: TRIP, seats: ['Bo'] });
  await openGroup(ana.page, site, TRIP, 2);
  return { ana, trip };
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

/** Signs out on the screen You, whatever the sheet asks. */
async function signOut(page: Page): Promise<void> {
  await link(page, 'You').tap();
  await button(page, 'Sign out').tap();
  const sheet = page.getByRole('dialog', { name: 'Sign out?' });
  // A key is always meant; a tap in the first moment of a sheet is not.
  await sheet.getByRole('button', { name: /^Sign out/ }).press('Enter');
}

const sessionOf = async (context: BrowserContext): Promise<string | null> =>
  (await context.cookies()).find(({ name }) => SESSION.test(name))?.value ?? null;

/** Takes the cookies of a phone to another one, and asks with them what the server says of the session. */
async function oldSession(
  { api, open }: Pick<People, 'api'> & { open: () => Promise<Phone> },
  cookies: Awaited<ReturnType<BrowserContext['cookies']>>,
): Promise<number> {
  const { context } = await open();
  await context.addCookies(cookies);
  const nothing: SyncRequest = {
    ...{ tag: null, account: null, cursors: {}, account_seq: null, account_rev: null },
    ...{ client_version: '1.0.0', ops: [], diag: null },
  };
  return (await api(context, 'POST', '/api/sync', nothing)).status();
}

/** Says whether the page has a service worker that runs. */
const isServed = (page: Page): Promise<boolean> =>
  page
    .evaluate(() =>
      Promise.race([
        navigator.serviceWorker.ready.then(() => true),
        new Promise<boolean>((done) => setTimeout(() => done(false), 1_000)),
      ]),
    )
    // The page loads once more after it has finished a sign-out, and cannot be asked in that moment.
    .catch(() => false);

/**
 * Holds a phone on which the app has started again to what a new one has.
 *
 * @param isFirst Says that the last page had no worker. WebKit does not list the worker of the next one then,
 *   though it has one that serves it.
 */
async function isAsNew(page: Page, words: readonly string[], isFirst = false): Promise<void> {
  // All of it in one look, and again when it is not so yet: the start that finishes a sign-out still has the old
  // worker and files at first, and loads the page once more at its end.
  await expect(async () => {
    const { tables, ...rest } = await storedOn(page);
    expect(isFirst ? Number(await isServed(page)) : rest.workers).toBe(1);
    expect(Object.keys(rest.caches)).toEqual([`shell-${String(await buildOf(page))}`]);
    expect(rest).toMatchObject({ databases: ['pitchkin'], local: [], hasPush: false });
    const { meta = [], settings = [], ...others } = tables ?? {};
    expect(Object.values(others).flat()).toEqual([]);
    expect(meta).toHaveLength(1);
    // The two times say when the next round may be, and a table that is new has no more than it needs.
    const [{ value }] = meta as [{ value: object }];
    expect({ ...EMPTY, ...value, nextAt: 0, backoff: 0 }).toEqual({ ...EMPTY, wiped: true });
    // A setting that nobody changed has no row.
    expect(settings).toEqual([]);
    const all = JSON.stringify([tables, rest]);
    for (const word of words) expect(all).not.toContain(word);
  }).toPass({ timeout: 20_000 });
  await expect(link(page, 'Sign in')).toBeVisible();
}

for (const isSilent of [false, true])
  test(`a sign-out leaves nothing, ${isSilent ? 'also when the browser is not told to empty itself' : 'and the next start finds a new phone'}`, async ({
    account,
    group,
    api,
    open,
  }) =>
    withSite(async (site) => {
      const { ana, trip } = await anaAt(site, { account, group });
      const { page, context } = ana;
      const cookies = await context.cookies();
      const words = [TRIP, trip.secret, trip.id, ana.email, ana.id, 'Ana'];
      // The app itself keeps a note there only for a while, so there would be nothing to delete.
      await page.evaluate(() => {
        localStorage.setItem('left-here', '1');
        sessionStorage.setItem('left-in-tab', '1');
      });
      const before = JSON.stringify(await storedOn(page));
      // What is looked for afterwards has to be there now, or the search proves nothing.
      for (const word of [
        TRIP,
        trip.secret,
        trip.id,
        ana.id,
        'Ana',
        `shell-${String(await buildOf(page))}`,
        'left-here',
        'left-in-tab',
      ])
        expect(before).toContain(word);

      Object.assign(site, { isBare: true, isSilent });
      await signOut(page);
      await expect(page).toHaveTitle('Bare');
      await expect.poll(() => storedOn(page)).toEqual(NOTHING);
      // Neither the session nor a passkey that was begun.
      expect(await context.cookies()).toEqual([]);
      expect(await oldSession({ api, open }, cookies)).toBe(401);
      expect(site.asked.filter(({ what }) => what === 'POST /api/auth/signout')).toHaveLength(1);

      site.isBare = false;
      await page.goto(site.origin);
      await isAsNew(page, words, true);
    }));

test('a sign-out without a network leaves a note, and the next start finishes it first', async ({
  account,
  group,
  api,
  open,
}) =>
  withSite(async (site) => {
    const { ana, trip } = await anaAt(site, { account, group });
    const { page, context } = ana;
    const cookies = await context.cookies();
    await context.setOffline(true);
    await add(page, 'Kim');
    await signOut(page);
    await expect(page.getByRole('heading', { level: 1, name: "You're signed out" })).toBeVisible();
    await expect(page.getByText('Signing out finishes when you open Pitchkin')).toBeVisible();
    await expect.poll(() => storedOn(page)).toEqual(ONLY_MARKER);

    site.asked.length = 0;
    await context.setOffline(false);
    await page.goto(site.origin);
    await isAsNew(page, [TRIP, trip.secret, 'Kim', ana.id]);
    // The server has heard of it before anything else, and nothing of what was not sent.
    expect(site.asked[0]?.what).toBe('POST /api/auth/signout');
    expect(site.asked.filter(({ what }) => what === 'POST /api/auth/signout')).toHaveLength(1);
    expect(site.asked.filter(({ ops }) => ops > 0)).toEqual([]);
    expect(await sessionOf(context)).toBeNull();
    expect(await oldSession({ api, open }, cookies)).toBe(401);
  }));

test('a page that is closed in the middle of a sign-out ends clean at the next start', async ({
  account,
  group,
  api,
  open,
}) =>
  withSite(async (site) => {
    const { ana, trip } = await anaAt(site, { account, group });
    const { page, context } = ana;
    const cookies = await context.cookies();
    // Whatever the server does with it, the page never hears of it.
    site.held = '/api/auth/signout';
    await signOut(page);
    await expect
      .poll(() => site.asked.some(({ what }) => what === 'POST /api/auth/signout'))
      .toBe(true);
    await page.close();
    site.held = null;

    const next = await context.newPage();
    await next.goto(site.origin);
    await isAsNew(next, [TRIP, trip.secret, ana.id]);
    expect(await sessionOf(context)).toBeNull();
    expect(await oldSession({ api, open }, cookies)).toBe(401);
  }));

for (const isEmpty of [false, true])
  test(`a page that is closed ${isEmpty ? 'when the phone is empty' : 'right after Sign out anyway'} ends clean, and nothing is sent`, async ({
    account,
    group,
    api,
    open,
  }) =>
    withSite(async (site) => {
      const { ana, trip } = await anaAt(site, { account, group });
      const { page, context } = ana;
      const cookies = await context.cookies();
      await context.setOffline(true);
      await add(page, 'Kim');
      await signOut(page);
      // Before this note nothing has been done yet, and the person is still signed in.
      await page.waitForFunction((name) => localStorage.getItem(name) !== null, MARKER);
      if (isEmpty) await expect.poll(() => storedOn(page)).toEqual(ONLY_MARKER);
      await page.close();
      site.asked.length = 0;
      await context.setOffline(false);

      const next = await context.newPage();
      await next.goto(site.origin);
      // The last page may have come as far as the service worker before it was closed. Nobody can say beforehand.
      const isFirst = await next.evaluate(() => navigator.serviceWorker.controller === null);
      await isAsNew(next, [TRIP, trip.secret, 'Kim', ana.id], isFirst);
      expect(site.asked.filter(({ ops }) => ops > 0)).toEqual([]);
      expect(await sessionOf(context)).toBeNull();
      expect(await oldSession({ api, open }, cookies)).toBe(401);
    }));

test('a phone that is signed out from elsewhere is emptied, and says what was lost', async ({
  account,
  group,
  api,
}) =>
  withSite(async (site) => {
    const { ana } = await anaAt(site, { account, group });
    const { page, context } = ana;
    await context.setOffline(true);
    await add(page, 'Kim');
    // Its session is ended with the same cookie from outside of the browser, and the phone knows nothing of it.
    const cookies = await context.cookies();
    expect((await api(context, 'POST', '/api/auth/signout')).ok()).toBe(true);
    await context.addCookies(cookies);
    const heard = page.waitForResponse((answer) => answer.status() === 401, { timeout: 20_000 });
    await context.setOffline(false);
    await comeBack(page);
    await heard;
    // The server may take its time, but not the phone once it knows.
    await expect(page.getByText('This phone was signed out.')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText("1 change that hadn't been sent was removed too.")).toBeVisible();
    await expect.poll(() => storedOn(page)).toEqual(NOTHING);
    expect(await sessionOf(context)).toBeNull();
    await expect(page.getByText(TRIP)).toHaveCount(0);

    await button(page, 'Continue').tap();
    await isAsNew(page, [TRIP, 'Kim', ana.id]);
  }));

test('a session that has run out takes everything but what was not sent', async ({
  account,
  group,
}) =>
  withSite(async (site) => {
    const { ana, trip } = await anaAt(site, { account, group });
    const { page, context } = ana;
    await context.setOffline(true);
    await add(page, 'Kim');
    await context.clearCookies();
    await context.setOffline(false);
    await comeBack(page);
    await expect(page.locator('[data-banner="expired"]')).toContainText(
      'Your 1 unsent change is still here.',
    );
    for (const isAgain of [false, true]) {
      if (isAgain) await page.goto(site.origin);
      // The banner first: a page that has nothing to show yet has no people either.
      await expect(page.locator('[data-banner="expired"]')).toBeVisible();
      await expect(people(page)).toHaveCount(0);
      const left = await storedOn(page);
      expect({ ...countsOf(left), settings: 0 }).toEqual({ meta: 1, outbox: 1, settings: 0 });
      // The group of the change stays known, so that it can be found, but without its name and whose it was.
      const rows = (left.tables?.['settings'] ?? []) as { key: string; value: unknown }[];
      expect(Object.fromEntries(rows.map(({ key, value }) => [key, value]))).toEqual({
        ...{ keepAsked: true, goneOf: null },
        goneGroups: [{ id: trip.id, name: null, why: expect.any(String), at: expect.any(Number) }],
      });
      const all = JSON.stringify(left.tables);
      expect(all).toContain('Kim');
      for (const word of [TRIP, trip.secret, ana.email, 'Bo']) expect(all).not.toContain(word);
    }
  }));

test('the other tab ends with the first one, and sends nothing any more', async ({
  account,
  group,
}) =>
  withSite(async (site) => {
    const { ana } = await anaAt(site, { account, group });
    const { page, context } = ana;
    const other = await context.newPage();
    await openGroup(other, site, TRIP, 2);
    await context.setOffline(true);
    await add(other, 'Kim');
    site.asked.length = 0;
    await page.bringToFront();
    await signOut(page);
    await expect(other.getByText('You signed out in another tab.')).toBeVisible();
    await expect(other.getByText(TRIP)).toHaveCount(0);
    await expect.poll(() => storedOn(other)).toEqual(ONLY_MARKER);
    // Something that a tab does late would show by then.
    await other.waitForTimeout(5_000);
    for (const tab of [page, other]) expect(await storedOn(tab)).toEqual(ONLY_MARKER);
    expect(site.asked).toEqual([]);
  }));

test('a group whose link was changed goes alone, and what waits for it arrives once', async ({
  account,
  group,
  guest,
  join,
  sendOps,
}) =>
  withSite(async (site) => {
    const ana = await account('Ana');
    const trip = await group(ana, { name: TRIP, seats: ['Kim'] });
    const club = await group(ana, { name: 'Book club', seats: ['Kim'] });
    const { page, context } = await guest(trip.path, 'Kim');
    await join(context, club.path, 'Kim');
    await openGroup(page, site, 'Book club', 2);
    await openGroup(page, site, TRIP, 2);
    await context.setOffline(true);
    await add(page, 'Lee');
    await link(page, 'Back').tap();
    await page.getByRole('link', { name: 'Book club' }).tap();
    await add(page, 'Mia');

    /** Finds the rows of a group on the phone, by its id. */
    const rowsOf = async (g: string): Promise<Record<string, number>> => {
      const { tables } = await storedOn(page);
      const { groups = [], seats = [], entities = [], ops = [], outbox = [] } = tables ?? {};
      const own = { groups, seats, entities, ops, outbox };
      const found = Object.entries(own).map(([name, rows]) => [
        name,
        rows.filter((row) => {
          const { id, g: of, group_id: from } = row as Record<string, unknown>;
          return (name === 'groups' ? id : (of ?? from)) === g;
        }).length,
      ]);
      return Object.fromEntries(found) as Record<string, number>;
    };
    expect(await rowsOf(trip.id)).toMatchObject({ groups: 1, outbox: 1 });
    const secret = 'n'.repeat(22);
    const { results } = await sendOps(ana.context, [
      {
        ...{ id: newEntityId(clock, rng), g: trip.id, at: clock.now() },
        ...{ k: 'link.reset', link: { from: trip.secret, to: secret } },
      },
    ]);
    expect(results).toMatchObject([{ status: 200 }]);
    await context.setOffline(false);
    // The other group goes on as if nothing had happened.
    await expect(people(page)).toHaveText([/Kim.*You/, /Ana/, 'Mia']);
    await expect
      .poll(() => rowsOf(trip.id))
      .toEqual({ groups: 0, seats: 0, entities: 0, ops: 0, outbox: 1 });
    expect((await rowsOf(club.id))['groups']).toBe(1);
    await page.goto(site.origin);
    await expect(page.getByRole('link', { name: 'Book club' })).toBeVisible();
    // Of the other one only the name is left, for what still waits.
    await expect(people(page).filter({ hasText: TRIP })).toContainText(
      "1 change not sent. Open the group's link to send it.",
    );

    await page.goto(`${site.origin}/g/${trip.id}#${secret}`);
    await people(page).getByRole('button', { name: 'Kim' }).tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Join as Kim' }).press('Enter');
    await expect(people(page)).toHaveText([/Kim.*You/, /Ana/, /Lee/]);
    await expect(page.getByText('Not sent yet', { exact: true })).toHaveCount(0);
    await ana.page.goto(`/g/${trip.id}`);
    await expect(people(ana.page)).toHaveText([/Ana.*You/, 'Kim', 'Lee']);
  }));

test('a sign-in whose answer was lost changes nothing until it is tried again', async ({
  account,
  group,
  guest,
}) =>
  withSite(async (site) => {
    const ana = await account('Ana');
    const trip = await group(ana, { name: TRIP, seats: ['Kim'] });
    const mom = await account('Mom');
    const { page } = await guest(trip.path, 'Kim');
    await openGroup(page, site, TRIP, 2);
    /** The device and the account that the phone takes itself for. */
    const me = async (): Promise<{ tag: string; account: string | null } | undefined> => {
      const { meta = [] } = (await storedOn(page)).tables ?? {};
      return (meta as { value: { identity?: { tag: string; account: string | null } } }[])
        .map(({ value }) => value.identity)
        .find(Boolean);
    };
    const { tag } = (await me()) ?? {};
    expect(await me()).toEqual({ tag, account: null });

    await page.goto(`${site.origin}/signin`);
    await page.getByLabel('Email').fill(mom.email);
    await page.getByLabel('Password', { exact: true }).fill(mom.password);
    site.cut = '/api/auth/signin';
    // A round that is under way ends before the sign-in begins.
    await button(page, 'Sign in').tap();
    await expect(page.getByText('Your sign-in may have gone through. Try again.')).toBeVisible();
    site.cut = null;
    site.asked.length = 0;
    expect(countsOf(await storedOn(page))).toMatchObject({ groups: 1, seats: 2 });
    await comeBack(page);
    // A round that was asked for would be there by then.
    await page.waitForTimeout(3_000);
    // The screen may offer the passkeys of the phone anew, and asks for that by itself.
    const asked = site.asked.filter(({ what }) => what !== 'POST /api/auth/passkey/options');
    expect(asked).toEqual([]);

    await button(page, 'Try again').tap();
    const later = button(page, 'Not now');
    await expect(later.or(link(page, 'Friends'))).toBeVisible();
    if (await later.isVisible()) await later.tap();
    await link(page, 'You').tap();
    await expect(page.locator('main').getByText('Mom', { exact: true })).toBeVisible();
    expect(await me()).toEqual({ tag, account: mom.id });
  }));
