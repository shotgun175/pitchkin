import { createHash } from 'node:crypto';
import type { BrowserContext, CDPSession, Page, Route } from '@playwright/test';
import type { SyncReply } from '@pitchkin/engine';
import { HOSTILE_TEXT } from '@pitchkin/testkit';
import { expect, test } from '../fixtures';
import { ORIGIN, randomText } from '../people';
import { hasWorker } from '../queue';

// The notices of the phone. The browser's own tools hand a message to the service worker, as a push service
// would. No push service is asked for an address: a stand-in gives one, and the real server stores it.

test.skip(
  () => test.info().project.name !== 'iphone-chromium',
  'only there a test can deliver a message',
);
// The small Chromium that Playwright takes without a window shows no notices. An iPhone has them in the
// installed app alone.
test.use({
  ...{ channel: 'chromium', standalone: true },
  launchOptions: {
    args: [
      // This browser also asks its maker for things that no page wants. The first list takes the place of
      // Playwright's own, so it names again what that turns off for the same reason.
      '--disable-features=PreconnectToSearch,AimEnabled,NetworkTimeServiceQuerying,OptimizationHints,Translate',
      // What it asks for outside of any page does not go through the proxy that refuses such requests.
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost',
    ],
  },
});
test.setTimeout(60_000);

const PATH = '/api/push/subscription';

/** Lets a phone show notices, and opens the app there with its service worker. */
async function openApp(page: Page): Promise<void> {
  await page.context().grantPermissions(['notifications'], { origin: ORIGIN });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Groups' })).toBeVisible();
  await hasWorker(page);
  // After its first round a page puts the address of the phone right by itself. That has to be over, or it could
  // do what a test expects of a tap.
  await page.reload({ waitUntil: 'commit' });
  await page.waitForResponse(`${ORIGIN}/api/sync`);
  await expect(page.getByRole('heading', { level: 1, name: 'Groups' })).toBeVisible();
}

/** Gives what delivers a message to the service worker of the app. */
async function pushTo(page: Page): Promise<(data: string) => Promise<void>> {
  const session: CDPSession = await page.context().newCDPSession(page);
  const found = new Promise<string>((done) => {
    session.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const mine = registrations.find(({ scopeURL }) => scopeURL.startsWith(ORIGIN));
      if (mine !== undefined) done(mine.registrationId);
    });
  });
  await session.send('ServiceWorker.enable');
  const registrationId = await found;
  return async (data) => {
    await session.send('ServiceWorker.deliverPushMessage', {
      ...{ origin: ORIGIN, registrationId, data },
    });
  };
}

type Notice = { title: string; body: string; tag: string; path: string };
/** Lists the notices that the phone shows. */
const notices = (page: Page): Promise<Notice[]> =>
  page.evaluate(async () => {
    const all = await (await navigator.serviceWorker.ready).getNotifications();
    return all.map(({ title, body, tag, data }) => ({
      ...{ title, tag, path: (data as { path: string }).path },
      // A name in a text is set apart by signs that nobody sees.
      body: body.replace(/[\u2066-\u2069]/g, ''),
    }));
  });

test('every message shows one notice, also one that nobody can read', async ({ account }) => {
  const { page } = await account('Ana');
  await openApp(page);
  const push = await pushTo(page);
  const activity = { body: 'New activity in Pitchkin', tag: 'activity', path: '/' };
  const messages: [string, Omit<Notice, 'title'>][] = [
    [
      // The server fills every message up to the same length.
      JSON.stringify({ v: 1, k: 'security', e: 'device.signin', l: 'Safari on iPhone' }).padEnd(
        512,
      ),
      {
        body: 'New sign-in on Safari on iPhone. Not you? Open Pitchkin and check.',
        ...{ tag: 'security-device.signin', path: '/activity' },
      },
    ],
    [
      JSON.stringify({ v: 1, k: 'owner', m: 'jobs_late' }),
      { body: 'Pitchkin needs a look: jobs_late', tag: 'owner', path: '/' },
    ],
    [JSON.stringify({ v: 2, k: 'news', text: 'Free money' }), activity],
    ['', activity],
  ];
  for (const [data, wanted] of messages) {
    await push(data);
    await expect.poll(() => notices(page), data).toEqual([{ title: 'Pitchkin', ...wanted }]);
    await page.evaluate(async () => {
      const all = await (await navigator.serviceWorker.ready).getNotifications();
      for (const notice of all) notice.close();
    });
    await expect.poll(() => notices(page)).toEqual([]);
  }
});

test('a text that means harm is only text in a notice', async ({ account }) => {
  const { page } = await account('Ana');
  await openApp(page);
  const push = await pushTo(page);
  // The name of a device has at most 40 letters, and the server has put it right.
  const lines = HOSTILE_TEXT.flatMap(({ line }) =>
    line !== null && line.length <= 40 ? [line] : [],
  );
  expect(lines.length).toBeGreaterThan(20);
  for (const line of lines) {
    await push(JSON.stringify({ v: 1, k: 'security', e: 'device.signin', l: line }));
    const wanted = {
      ...{ title: 'Pitchkin', tag: 'security-device.signin', path: '/activity' },
      body: `New sign-in on ${line}. Not you? Open Pitchkin and check.`,
    };
    await expect.poll(() => notices(page), line).toEqual([wanted]);
  }
});

test('a tap on a notice opens what it is about in the window that is open', async ({ account }) => {
  const { page, context } = await account('Ana');
  await openApp(page);
  const push = await pushTo(page);
  await push(JSON.stringify({ v: 1, k: 'security', e: 'password.changed', l: 'Chrome' }));
  await expect.poll(() => notices(page)).toHaveLength(1);
  // No tool taps a notice, so the worker is told of a tap in the browser's words.
  const worker = context.serviceWorkers().find((each) => each.url().startsWith(ORIGIN));
  expect(worker).toBeDefined();
  await worker?.evaluate(async () => {
    type Scope = {
      registration: ServiceWorkerRegistration;
      dispatchEvent: (event: Event) => boolean;
      NotificationEvent: new (name: string, o: { notification?: Notification }) => Event;
    };
    const scope = globalThis as unknown as Scope;
    const [notification] = await scope.registration.getNotifications();
    const tap = new scope.NotificationEvent('notificationclick', {
      ...(notification === undefined ? {} : { notification }),
    });
    // The browser lets only its own events be waited for. It may also refuse to bring the window to the
    // front without a real tap.
    const waited: Promise<unknown>[] = [];
    Object.defineProperty(tap, 'waitUntil', { value: (one: Promise<unknown>) => waited.push(one) });
    scope.dispatchEvent(tap);
    await Promise.allSettled(waited);
  });
  await expect(page).toHaveURL(`${ORIGIN}/activity`);
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible();
  expect(context.pages()).toHaveLength(1);
  expect(await notices(page)).toEqual([]);
});

test('an open window asks the server once after a message', async ({ account }) => {
  const { page } = await account('Ana');
  await openApp(page);
  const push = await pushTo(page);
  let rounds = 0;
  page.on('request', (request) => {
    if (request.url() === `${ORIGIN}/api/sync`) rounds += 1;
  });
  // Right after a round, so that the clock asks for none in the time that the test looks.
  const answered = page.waitForResponse(`${ORIGIN}/api/sync`);
  await page.evaluate(() => void dispatchEvent(new Event('online')));
  // After an answer that is none the next round waits longer than this test does.
  expect((await answered).status()).toBe(200);
  await page.waitForTimeout(500);
  expect(rounds).toBe(1);
  await push('');
  // That begins two seconds after the last one is stored, and a slow disk takes its time for that.
  await expect.poll(() => rounds, { timeout: 10_000 }).toBe(2);
  await page.waitForTimeout(6_000);
  expect(rounds).toBe(2);
});

test.describe('the address of the phone', () => {
  /** Stands in for the push service of the browser. What it gave lasts as long as the tab. */
  function standIn(prefix: string): void {
    type Kept = { endpoint: string; key: number[] };
    const read = (name: string): string | null => sessionStorage.getItem(`test-push-${name}`);
    const keep = (name: string, value: string): void =>
      sessionStorage.setItem(`test-push-${name}`, value);
    const encode = (bytes: number[]): string =>
      btoa(String.fromCharCode(...bytes))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/, '');
    const make = ({ endpoint, key }: Kept): PushSubscription => {
      const point = [4, ...Array.from({ length: 64 }, (_, n) => n)];
      const keys = { p256dh: encode(point), auth: encode(point.slice(0, 16)) };
      const subscription = {
        endpoint,
        options: { applicationServerKey: Uint8Array.from(key).buffer, userVisibleOnly: true },
        toJSON: () => ({ endpoint, keys }),
        unsubscribe: () => {
          sessionStorage.removeItem('test-push-kept');
          return Promise.resolve(true);
        },
      };
      return subscription as unknown as PushSubscription;
    };
    PushManager.prototype.getSubscription = () => {
      const kept = read('kept');
      return Promise.resolve(kept === null ? null : make(JSON.parse(kept) as Kept));
    };
    PushManager.prototype.subscribe = (options) => {
      const n = Number(read('count') ?? '0') + 1;
      const key = [...(options?.applicationServerKey as Uint8Array<ArrayBuffer>)];
      const kept = { endpoint: `https://fcm.googleapis.com/fcm/send/${prefix}-${n}`, key };
      keep('count', String(n));
      keep('kept', JSON.stringify(kept));
      return Promise.resolve(make(kept));
    };
  }

  type Asked = { method: string; endpoint: string | null };
  /** Lists what a phone tells the server of its address from now on. */
  function tellings(context: BrowserContext): Asked[] {
    const all: Asked[] = [];
    context.on('request', (request) => {
      if (request.url() !== `${ORIGIN}${PATH}`) return;
      const body = request.postDataJSON() as { endpoint: string } | null;
      all.push({ method: request.method(), endpoint: body?.endpoint ?? null });
    });
    return all;
  }
  const toggle = (page: Page): ReturnType<Page['getByRole']> =>
    page.getByRole('switch', { name: 'Notices on this phone' });
  /** Turns the notices on, and gives the address that the stand-in gave. */
  async function turnOn(page: Page): Promise<{ told: Asked[]; address: (n: number) => string }> {
    const prefix = randomText(12);
    await page.context().addInitScript(standIn, prefix);
    const told = tellings(page.context());
    await openApp(page);
    await page.getByRole('link', { name: 'You', exact: true }).tap();
    await expect(toggle(page)).not.toBeChecked();
    expect(told).toEqual([]);
    // The switch shows at once what the person wants. A page that loads again before the server has answered
    // sends the address once more, as it should.
    const heard = page.waitForResponse(`${ORIGIN}${PATH}`);
    await toggle(page).tap();
    await heard;
    const address = (n: number): string => `https://fcm.googleapis.com/fcm/send/${prefix}-${n}`;
    await expect.poll(() => told).toEqual([{ method: 'PUT', endpoint: address(1) }]);
    await expect(toggle(page)).toBeChecked();
    return { told, address };
  }
  /** Waits for the round after a start, and for what a phone does about its address then. */
  async function startAgain(page: Page): Promise<void> {
    await page.reload({ waitUntil: 'commit' });
    await page.waitForResponse(`${ORIGIN}/api/sync`);
    await expect(toggle(page)).toBeVisible();
    await page.waitForTimeout(2_000);
  }

  test('is made anew when the server has another key', async ({ account }) => {
    const { page, context } = await account('Ana');
    const { told, address } = await turnOn(page);
    await startAgain(page);
    expect(told).toHaveLength(1);

    const key = Buffer.from([4, ...Array.from({ length: 64 }, (_, n) => 200 - n)]).toString(
      'base64url',
    );
    const fp = createHash('sha256').update(key).digest('base64url').slice(0, 16);
    await context.route('**/api/sync', async (route: Route) => {
      const answer = await route.fetch();
      const reply = (await answer.json()) as SyncReply;
      const push = { ...reply.config.push, fp };
      const config = { ...reply.config, vapid: { key, fp }, push };
      await route.fulfill({ response: answer, json: { ...reply, config } });
    });
    await startAgain(page);
    const both = [1, 2].map((n) => ({ method: 'PUT', endpoint: address(n) }));
    await expect.poll(() => told).toEqual(both);
    await expect(toggle(page)).toBeChecked();
    // From now on everything is right.
    await startAgain(page);
    expect(told).toEqual(both);
  });

  test('goes from the server when the notices are turned off, with one request', async ({
    account,
    sendOps,
  }) => {
    const { page, context } = await account('Ana');
    const { told } = await turnOn(page);
    expect((await sendOps(context, [])).config.push.subscribed).toBe(true);
    await toggle(page).tap();
    await expect(toggle(page)).not.toBeChecked();
    await expect.poll(() => told.slice(1)).toEqual([{ method: 'DELETE', endpoint: null }]);
    await expect.poll(async () => (await sendOps(context, [])).config.push.subscribed).toBe(false);
    await startAgain(page);
    expect(told).toHaveLength(2);
    await expect(toggle(page)).not.toBeChecked();
  });

  test('is not handed on to another account on the same phone', async ({ account, signIn }) => {
    const [ana, mom] = [await account('Ana'), await account('Mom')];
    const { page, context } = ana;
    const { told } = await turnOn(page);
    // The session is gone without a sign-out on this phone, which would take the address back itself.
    await context.clearCookies();
    await signIn(context, mom);
    await startAgain(page);
    await expect(page.locator('main').getByText('Mom', { exact: true })).toBeVisible();
    await expect(toggle(page)).not.toBeChecked();
    expect(told.filter(({ method }) => method === 'PUT')).toHaveLength(1);
    expect(
      await page.evaluate(async () =>
        (await navigator.serviceWorker.ready).pushManager.getSubscription(),
      ),
    ).toBeNull();
  });
});
