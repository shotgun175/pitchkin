import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { appPort } from '../stack';

// The answer to a request of the last person comes when the next one is in already. Its headers tell the
// browser to delete the cookie and all that the app stores, whoever that belongs to by then.

test.skip(
  () => !['iphone-webkit', 'iphone-chromium'].includes(test.info().project.name),
  'the two browsers of an iPhone are enough',
);
// A page waits eight seconds for the answer to a sign-out.
test.setTimeout(90_000);

/** Something that a test waits for, and says when it has come. */
type Gate<T> = { wait: Promise<T>; open: (value: T) => void };
function gate<T>(): Gate<T> {
  let open: (value: T) => void = () => undefined;
  const wait = new Promise<T>((done) => (open = done));
  return { wait, open };
}

/** The next request of a path: it is held before the server has it, and its answer before the page has it. */
type Hold = {
  path: string;
  /** Opens when the request is there. */
  here: Gate<void>;
  /** Lets the request go on to the server. */
  send: Gate<void>;
  /** Says what the server answered: the status, and whether the answer empties the phone. */
  answered: Gate<{ status: number; isWiping: boolean }>;
  /** Lets the answer go on to the page. */
  arrive: Gate<void>;
  /** Says that the page did not wait for the answer. */
  isCut: boolean;
};

/** Stands before the stack, passes everything on, and holds what a test wants held. */
async function startHolder(): Promise<{
  origin: string;
  hold: (path: string) => Hold;
  stop: () => void;
}> {
  const holds: Hold[] = [];
  const pass = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const at = holds.findIndex(({ path }) => path === req.url);
    const hold = at < 0 ? undefined : holds.splice(at, 1)[0];
    if (hold !== undefined) {
      res.on('close', () => (hold.isCut = !res.writableFinished));
      hold.here.open();
      await hold.send.wait;
    }
    // The server takes a change only from its own origin.
    const own = `localhost:${appPort()}`;
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: own };
    if (headers.origin !== undefined) headers.origin = `http://${own}`;
    const up = http.request({
      ...{ host: 'localhost', port: appPort(), method: req.method, path: req.url, headers },
    });
    up.end(Buffer.concat(chunks));
    const [answer] = (await once(up, 'response')) as [http.IncomingMessage];
    const body: Buffer[] = [];
    for await (const chunk of answer) body.push(chunk as Buffer);
    const status = answer.statusCode ?? 500;
    hold?.answered.open({ status, isWiping: 'clear-site-data' in answer.headers });
    await hold?.arrive.wait;
    const kept = { ...answer.headers };
    delete kept['transfer-encoding'];
    res.writeHead(status, kept).end(Buffer.concat(body));
  };
  const server = http.createServer((req, res) => {
    pass(req, res).catch(() => res.destroy());
  });
  server.listen(0, 'localhost');
  await once(server, 'listening');
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    hold: (path) => {
      const hold: Hold = {
        ...{ path, isCut: false },
        ...{ here: gate<void>(), send: gate<void>(), arrive: gate<void>() },
        answered: gate(),
      };
      holds.push(hold);
      return hold;
    },
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Waits until somebody is in, whom the screen You names. */
async function isHere(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name: 'You', exact: true }).tap();
  await expect(page.locator('main').getByText(name, { exact: true })).toBeVisible();
}

/** Signs in from the first screen, without loading the page anew. */
async function comesIn(page: Page, who: { email: string; password: string }): Promise<void> {
  // Before that the app may have waited for the answer to a sign-out.
  const signIn = page.getByRole('link', { name: 'Sign in', exact: true });
  await expect(signIn).toBeVisible({ timeout: 20_000 });
  await signIn.tap();
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).tap();
  const later = page.getByRole('button', { name: 'Not now', exact: true });
  const tab = page.getByRole('link', { name: 'You', exact: true });
  await expect(later.or(tab)).toBeVisible({ timeout: 45_000 });
  if (await later.isVisible()) await later.tap();
}

/** Signs out by the button of the screen You. */
async function signsOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out', exact: true }).tap();
  const sheet = page.getByRole('dialog', { name: 'Sign out?' });
  // The sheet takes no tap in its first moment.
  await page.waitForTimeout(500);
  await sheet.getByRole('button', { name: 'Sign out', exact: true }).tap();
}

/** Has a page ask for a round, and waits until that is on its way. */
async function asks(page: Page, hold: Hold): Promise<void> {
  await expect(async () => {
    // A round within some seconds of the last one is not made.
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await Promise.race([
      hold.here.wait,
      page.waitForTimeout(1_000).then(() => Promise.reject(new Error('no round yet'))),
    ]);
  }).toPass({ timeout: 20_000 });
}

/** Has the late answer come, and holds the phone to what the next person has there. */
async function keeps(page: Page, name: string, hold: Hold): Promise<void> {
  const wasCut = hold.isCut;
  hold.arrive.open();
  // The browser does what the headers say without a word to the page.
  await page.waitForTimeout(1_000);
  await page.reload();
  await isHere(page, name);
  expect(wasCut).toBe(true);
}

test('a sign-out that was left over, and is given up, takes nothing from the next person', async ({
  account,
}) => {
  const [ana, mom] = [await account('Ana'), await account('Mom')];
  const holder = await startHolder();
  try {
    const { page } = ana;
    await page.goto(holder.origin);
    await isHere(page, 'Ana');
    const hold = holder.hold('/api/auth/signout');
    hold.send.open();
    // The app was stopped in the middle of a sign-out, and finishes it now.
    await page.evaluate(() => localStorage.setItem('pending_signout', 'here:1'));
    await page.goto(holder.origin);
    expect(await hold.answered.wait).toEqual({ status: 200, isWiping: true });
    await comesIn(page, mom);
    await isHere(page, 'Mom');
    await keeps(page, 'Mom', hold);
  } finally {
    holder.stop();
  }
});

test('a round of another page that hears of the sign-out late takes nothing from the next person', async ({
  account,
}) => {
  const [ana, mom] = [await account('Ana'), await account('Mom')];
  const holder = await startHolder();
  try {
    const { page, context } = ana;
    await page.goto(holder.origin);
    await isHere(page, 'Ana');
    const other = await context.newPage();
    await other.goto(holder.origin);
    await isHere(other, 'Ana');
    const hold = holder.hold('/api/sync');
    await asks(other, hold);
    await signsOut(page);
    await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible({
      timeout: 20_000,
    });
    // The server sees the request only now, and says that the device was signed out.
    hold.send.open();
    expect(await hold.answered.wait).toEqual({ status: 401, isWiping: true });
    await comesIn(page, mom);
    await isHere(page, 'Mom');
    await keeps(page, 'Mom', hold);
  } finally {
    holder.stop();
  }
});

test('a page that stood still while the other one signed out does not end the sign-in after it', async ({
  account,
}) => {
  const [ana, mom] = [await account('Ana'), await account('Mom')];
  const holder = await startHolder();
  try {
    const { page, context } = ana;
    await page.goto(holder.origin);
    await isHere(page, 'Ana');
    const other = await context.newPage();
    await other.goto(holder.origin);
    await isHere(other, 'Ana');
    const hold = holder.hold('/api/sync');
    await asks(other, hold);
    // Requests that the page waits for without doing anything else, as when the phone puts it to sleep. WebKit
    // gives each of them up after ten seconds.
    const sleeps = Array.from({ length: 6 }, () => holder.hold('/api/sleep'));
    await other.evaluate(() => {
      setTimeout(() => {
        for (let isAsleep = true; isAsleep;) {
          const request = new XMLHttpRequest();
          request.open('GET', '/api/sleep', false);
          try {
            request.send();
            isAsleep = false;
          } catch {
            // It was given up, and the page sleeps on.
          }
        }
      }, 0);
    });
    await sleeps[0]?.here.wait;
    const out = holder.hold('/api/auth/signout');
    out.send.open();
    await signsOut(page);
    expect((await out.answered.wait).status).toBe(200);
    // The answer to the round lies there before the word that the phone is emptied, so the page hears it
    // first when it wakes.
    hold.send.open();
    expect((await hold.answered.wait).status).toBe(401);
    hold.arrive.open();
    await page.waitForTimeout(500);
    const isBack = page.waitForEvent('load');
    out.arrive.open();
    await isBack;
    // In WebKit the page that sleeps keeps the database, so the other one can only start once it wakes.
    await page.waitForTimeout(1_000);
    for (const { send, arrive } of sleeps) {
      send.open();
      arrive.open();
    }
    const signIn = page.getByRole('link', { name: 'Sign in', exact: true });
    await expect(signIn).toBeVisible({ timeout: 30_000 });
    await signIn.tap();
    await page.getByLabel('Email').fill(mom.email);
    await expect(other.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(3_000);
    await expect(page.getByLabel('Email')).toHaveValue(mom.email);
    await page.getByLabel('Password', { exact: true }).fill(mom.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).tap();
    const later = page.getByRole('button', { name: 'Not now', exact: true });
    await expect(later.or(page.getByRole('link', { name: 'You', exact: true }))).toBeVisible();
    if (await later.isVisible()) await later.tap();
    await isHere(page, 'Mom');
  } finally {
    holder.stop();
  }
});
