import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../../src/lib/app/app.svelte';
import { watchInstall, type InstallHint } from '../../../src/lib/app/install.svelte';
import { SettingsStore } from '../../../src/lib/db/settings';
import { PitchkinDb } from '../../../src/lib/db/schema';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import Banners from '../../../src/lib/ui/Banners.svelte';
import { addBill, createGroup, G, G2, queued, uuid } from '../../node/sync/helpers/make';
import { ANA } from '../../node/sync/helpers/phone';
import { deleteDatabase, newName, until } from '../db/names';
import { NOW, ShownApp, ShownUpdate } from '../fixtures/shown-app.svelte';
import { expectNoAxe } from '../ui/axe';
import '../ui/look';
import { asks, GUEST, MOM, problem, syncsGet, World } from './tab';

const G3 = uuid('group', 3);
const SECOND = 1_000;
const DAY = 86_400_000;
const DESK = { hint: 'none', isInstalled: true, isApple: false } as const;
const IPHONE = { hint: 'ios', isInstalled: false, isApple: true } as const;
const ANDROID = { hint: 'android', isInstalled: false, isApple: false } as const;
const TAB = { hint: 'none', isInstalled: false, isApple: false } as const;

/** The words of the banners that show, from the top. */
const shown = (): string[] =>
  [...document.querySelectorAll('.banner > .words p')].map((each) =>
    (each.textContent ?? '').trim(),
  );
/** Waits until the banners say this and nothing else. */
const say = (...words: string[]): Promise<void> => vi.waitFor(() => expect(shown()).toEqual(words));
/** Long enough for what the database says to be on the screen. */
const moment = (): Promise<void> => new Promise((done) => setTimeout(done, 200));
const button = (name: string): ReturnType<typeof page.getByRole> =>
  page.getByRole('button', { name, exact: true });

const INSTALL = 'Add Pitchkin to your Home Screen to open it faster.';

beforeEach(() => i18n.use('en'));

describe('the banners say', () => {
  let db: PitchkinDb;
  let app: ShownApp;
  let update: ShownUpdate;
  const to = vi.fn<(path: string) => void>();
  beforeEach(async () => {
    db = new PitchkinDb(newName());
    await db.open();
    app = new ShownApp(new SettingsStore(db));
    update = new ShownUpdate();
    to.mockReset();
  });
  afterEach(async () => {
    db.close();
    await deleteDatabase(db.name);
  });

  /** Shows the banners, once the settings that they need are read. */
  async function show(
    device: { hint: InstallHint; isInstalled: boolean; isApple: boolean } = DESK,
    isKept = false,
    path = '/',
  ): Promise<void> {
    await render(Banners, { app: app.asApp, update, leave: { to }, path, isKept, device });
  }
  const wait = (n: number, age = 60 * SECOND): void => {
    app.unsent = { ...app.unsent, waiting: n, oldest: NOW - age, over24h: age >= DAY };
  };

  const KEPT = "You've been signed out on this phone.";
  it.each<[string, number, number, string]>([
    ['nothing', 0, 0, `${KEPT} Sign in or open the group's link to go on.`],
    [
      "a guest's",
      3,
      3,
      `${KEPT} Your 3 unsent changes are still here. Open the group's link again and pick the same name to send them.`,
    ],
    [
      "one of a guest's",
      1,
      1,
      `${KEPT} Your 1 unsent change is still here. Open the group's link again and pick the same name to send it.`,
    ],
    [
      "an account's",
      2,
      0,
      `${KEPT} Your 2 unsent changes are still here. Sign in to the same account to send them. Another account would remove them.`,
    ],
    [
      'those of both',
      3,
      1,
      `${KEPT} Your 3 unsent changes are still here. Open the group's link again and pick the same name to send some of them. Sign in to the same account to send the others. Another account would remove them.`,
    ],
  ])('what a session that ended left here: %s', async (_whose, kept, keptGuest, words) => {
    Object.assign(app, { phase: 'signed_out', reason: 'expired', identity: null });
    app.unsent = { ...app.unsent, kept, keptGuest };
    await show();
    await say(words);
  });

  it('that a form which is still open cannot be saved', async () => {
    Object.assign(app, { phase: 'signed_out', reason: 'expired' });
    await show(DESK, true);
    await say(
      "You've been signed out. What you typed here can't be saved. Copy it if you need it.",
    );
    await expect.element(page.getByRole('alert')).toBeInTheDocument();
  });

  it('that a sign-up waits, on every screen but its own and to nobody with an account', async () => {
    app.begun = {
      ...{ invite: { id: 'one', secret: 's' }, name: 'Lee', email: 'lee@example.com', uid: 'u' },
      ...{ step: 'verify', made: true, sent: false, startedAt: NOW },
    };
    Object.assign(app, { phase: 'signed_out', identity: null });
    await show(DESK, false, '/privacy');
    await say("Your account isn't finished yet.");
    await button('Finish signing up').click();
    expect(to.mock.calls).toEqual([['/i/one']]);
    expect(document.body.innerHTML).not.toMatch(/lee@|Lee/);
    app.identity = { tag: 'tag', account: 'someone' };
    app.phase = 'ready';
    await say();
    app.identity = { tag: 'tag', account: null };
    await say("Your account isn't finished yet.");
    document.body.innerHTML = '';
    await show(DESK, false, '/i/one');
    await moment();
    await say();
  });

  it('nothing of the Home Screen beside an invite', async () => {
    app.identity = { tag: 'tag', account: null };
    await show(IPHONE, false, '/i/one');
    await moment();
    await say();
  });

  it('that a sign-in may have gone through', async () => {
    Object.assign(app, { phase: 'signed_out', reason: 'unsure' });
    await show();
    await say("Your last try may have worked. Sign in again, or open your group's link again.");
  });

  it('what a sign-out waits for', async () => {
    Object.assign(app, { phase: 'signed_out', reason: 'offline', pending: true });
    await show();
    await say("Signing out finishes when you open Pitchkin on this phone while you're online.");
    app.reason = 'other_tab';
    await say('Signing out finishes when you close the other tabs with Pitchkin.');
  });

  it('that the phone is full, before anything that can wait', async () => {
    app.full = true;
    app.discarded = 3;
    app.online = false;
    await show();
    await say(
      "This phone is out of space. Free some, or your changes can't be saved.",
      "3 changes made under another name or account weren't sent.",
    );
  });

  it('that what was given up is still here', async () => {
    app.undropped = 1;
    await show();
    await say("1 change that you gave up is still on this phone. It hasn't been sent.");
  });

  it("how much is nobody's, asks before it goes, and says how much went", async () => {
    app.unsent = { ...app.unsent, nobodys: { count: 2, oldest: Date.UTC(2026, 11, 24, 12) } };
    const removeNobodys = vi.fn(() => Promise.resolve(3));
    Object.assign(app, { removeNobodys });
    await show();
    // The day there is a day ahead of London.
    await say(
      "2 changes from December 25, 2026 are still on this phone, but Pitchkin can't tell who made them, so they can't be sent.",
    );
    await button('Remove').click();
    await expect.element(page.getByRole('dialog', { name: 'Remove 2 changes?' })).toBeVisible();
    expect(removeNobodys).not.toHaveBeenCalled();
    await new Promise((done) => setTimeout(done, 450));
    await button('Keep them').click();
    expect(removeNobodys).not.toHaveBeenCalled();
    await button('Remove').click();
    await new Promise((done) => setTimeout(done, 450));
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    app.unsent = { ...app.unsent, nobodys: { count: 0, oldest: null } };
    await expect.element(page.getByRole('dialog', { name: '3 changes removed.' })).toBeVisible();
    expect(removeNobodys).toHaveBeenCalledOnce();
  });

  it('that the server takes nothing more today', async () => {
    wait(1, 11 * 60 * SECOND);
    app.last = { status: 'waiting', discarded: 0, newOps: 0, gone: [] };
    await show();
    await say(
      "Your changes are saved on this phone. Pitchkin sends them while it's open, so look in again later.",
    );
    // It was promised yesterday as well.
    wait(1, 5 * DAY);
    await say("Changes haven't been sent for over a day. Pitchkin keeps trying.");
  });

  it('that something was refused, and lead to it', async () => {
    app.unsent = { ...app.unsent, blocked: 2 };
    app.refusedIn = [G, G2];
    await show();
    await say("2 changes couldn't be sent.");
    await button('Take a look').click();
    expect(to.mock.calls).toEqual([[`/g/${G}`]]);
  });

  it('that something was refused without a button on the screen that it would lead to', async () => {
    app.unsent = { ...app.unsent, blocked: 1 };
    app.refusedIn = [G];
    await show(DESK, false, `/g/${G}`);
    await say("1 change couldn't be sent.");
    await expect.element(button('Take a look')).not.toBeInTheDocument();
    app.refusedIn = [G2];
    await expect.element(button('Take a look')).toBeVisible();
  });

  it('that something was refused in the next group too, once they look at the first', async () => {
    app.unsent = { ...app.unsent, blocked: 2 };
    app.refusedIn = [G, G2];
    await show(DESK, false, `/g/${G}`);
    await button('Take a look').click();
    expect(to.mock.calls).toEqual([[`/g/${G2}`]]);
  });

  it.each([
    [G, G2],
    [G2, G3],
    [G3, G],
  ])('that something was refused, and lead from %s on to the next of three', async (at, next) => {
    app.unsent = { ...app.unsent, blocked: 3 };
    app.refusedIn = [G, G2, G3];
    await show(DESK, false, `/g/${at}`);
    await button('Take a look').click();
    expect(to.mock.calls).toEqual([[`/g/${next}`]]);
  });

  it('that changes have waited for over a day', async () => {
    wait(2, DAY);
    app.online = false;
    await show();
    await say(
      "You have changes that haven't been sent for over a day. They live only on this phone. Connect to the internet to send them.",
      "You're offline. Changes are saved on this phone and sent later.",
    );
  });

  it('that a browser may lose what waits, and send it at once', async () => {
    wait(2);
    const syncNow = vi.fn(() => Promise.resolve());
    Object.assign(app, { syncNow });
    await show(IPHONE);
    await say(
      '2 changes are saved only in this browser, and Safari can delete them after 7 days without a visit. Keep this page open until they are sent. Then add Pitchkin to your Home Screen.',
    );
    expect(document.body.textContent).not.toContain('Show me how');
    await button('Send now').click();
    expect(syncNow).toHaveBeenCalledOnce();
    app.online = false;
    await expect.element(button('Send now')).not.toBeInTheDocument();
    // Once all is sent, the steps are safe to take.
    app.online = true;
    app.unsent = { ...app.unsent, waiting: 0, oldest: null };
    await say(INSTALL);
    await button('Show me how').click();
    await expect
      .element(page.getByRole('dialog', { name: 'Add Pitchkin to your Home Screen' }))
      .toBeVisible();
  });

  it.each([
    ['an account to sign in there', 'someone', 'and sign in there.'],
    ['a guest to paste the link there', null, 'and paste the group link there.'],
  ])('in the steps to the Home Screen tell %s', async (_, account, words) => {
    app.identity = { tag: 'tag', account };
    await show(IPHONE);
    await button('Show me how').click();
    await expect.element(page.getByText(`from the Home Screen ${words}`)).toBeVisible();
  });

  it.each([
    ['safari', 'To add Pitchkin to your Home Screen, open this page in Safari first.'],
    ['chrome', 'To add Pitchkin to your Home screen, open this page in Chrome first.'],
  ] as const)('to open %s first, without steps, inside another app', async (hint, words) => {
    await show({ hint, isInstalled: false, isApple: hint === 'safari' });
    await say(words);
    await expect.element(button('Show me how')).not.toBeInTheDocument();
    await button('Dismiss').click();
    await say();
  });

  it('nothing of the Home Screen any more once the app was installed from this tab', async () => {
    const rest = watchInstall();
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('(Linux; Android 16)');
    await render(Banners, { app: app.asApp, update, leave: { to }, path: '/' });
    await say(INSTALL);
    window.dispatchEvent(new Event('appinstalled'));
    await say();
    agent.mockRestore();
    rest();
  });

  it("that it did not work when what is nobody's could not be removed", async () => {
    app.unsent = { ...app.unsent, nobodys: { count: 2, oldest: NOW } };
    const removeNobodys = vi.fn(() => Promise.reject(new Error('no')));
    Object.assign(app, { removeNobodys });
    await show();
    await button('Remove').click();
    await new Promise((done) => setTimeout(done, 450));
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect.element(page.getByText("That didn't work. Try again.")).toBeVisible();
    await expect.element(page.getByRole('dialog', { name: 'Remove 2 changes?' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    expect(removeNobodys).toHaveBeenCalledTimes(2);
    // Nothing of it is left the next time.
    await button('Keep them').click();
    await button('Remove').click();
    await expect.element(page.getByRole('dialog', { name: 'Remove 2 changes?' })).toBeVisible();
    expect(document.body.textContent).not.toContain("That didn't work");
  });

  it('something, and leaves the focus on the page when it goes', async () => {
    const main = document.createElement('main');
    main.innerHTML = '<h1 tabindex="-1">Groups</h1>';
    document.body.append(main);
    onTestFinished(() => main.remove());
    const title = page.getByRole('heading', { level: 1 });
    await show(IPHONE);
    await button('Dismiss').click();
    await expect.element(title).toHaveFocus();
    // The button that sends goes once all is sent.
    wait(2);
    Object.assign(app, {
      syncNow: () => {
        app.unsent = { ...app.unsent, waiting: 0, oldest: null };
        return Promise.resolve();
      },
    });
    await button('Send now').click();
    await expect.element(button('Send now')).not.toBeInTheDocument();
    await expect.element(title).toHaveFocus();
  });

  it('that things are saved only where they are', async () => {
    const calm = 'Changes are saved on this phone and sent later.';
    app.online = false;
    await show();
    await say(`You're offline. ${calm}`);
    app.full = true;
    await say(
      "This phone is out of space. Free some, or your changes can't be saved.",
      "You're offline.",
    );
    app.full = false;
    // While nobody can say who is here, every form is off.
    app.isAsking = true;
    await say("You're offline. Nothing can be saved until you've been online for a moment.");
    app.isAsking = false;
    app.phase = 'signed_out';
    await say("You're offline.");
    app.online = true;
    app.last = { status: 'maintenance', discarded: 0, newOps: 0, gone: [] };
    await say('Pitchkin is being worked on.');
    app.phase = 'ready';
    await say("Pitchkin is being worked on. You can keep adding things; they'll be sent later.");
  });

  it('nothing of Safari anywhere else', async () => {
    wait(1);
    await show(TAB);
    await say('1 change is saved only in this browser. Keep this page open until it is sent.');
  });

  it('how to get to the Home Screen, and not for 30 days once it was put away', async () => {
    await show(ANDROID);
    await say(INSTALL);
    await button('Dismiss').click();
    await say();
    expect((await app.settings.all()).installHiddenAt).toBe(NOW);
    app.time = NOW + 30 * DAY;
    await say(INSTALL);
  });

  it('how to get to the Home Screen only above the list of groups', async () => {
    const props = { app: app.asApp, update, leave: { to }, device: ANDROID };
    const { rerender } = await render(Banners, { ...props, path: '/' });
    await say(INSTALL);
    await rerender({ path: '/new' });
    await say();
  });

  it('what the owner has to say, as text, until it was read', async () => {
    const text = '<img src=x onerror=alert(1)> <a href="https://example.com">Back at 6</a>';
    app.notices({ id: 'one', code: 'info', since: NOW, text });
    await show();
    await say(text);
    expect(document.querySelector('.banners a, .banners img')).toBeNull();
    await button('Dismiss').click();
    await say();
    expect((await app.settings.all()).hiddenNotices).toEqual(['one']);
  });

  it('nothing again of what was put away before', async () => {
    const notice = { code: 'info', since: NOW };
    app.notices({ ...notice, id: 'one', text: 'One' }, { ...notice, id: 'two', text: 'Two' });
    await show();
    await say('One', 'Two');
    await button('Dismiss').first().click();
    await say('Two');
    await button('Dismiss').click();
    await say();
    await moment();
    expect(shown()).toEqual([]);
  });

  it('what the owner has to say also after a sign-out that had to wait', async () => {
    app.notices({ id: 'one', code: 'info', since: NOW, text: 'Back at 6' });
    [app.phase, app.pending] = ['signed_out', true];
    // Until it is finished the app has no database to read.
    const all = vi.spyOn(app.settings, 'all').mockRejectedValue(new Error('no'));
    await show();
    await moment();
    expect(shown()).toHaveLength(1);
    all.mockRestore();
    app.pending = false;
    await say('Back at 6');
  });

  it('that there is a new version, and what it waits for', async () => {
    update.state = 'ready';
    await show();
    await say('A new version is ready.');
    wait(1);
    await say('A new version is ready. Your changes are sent first.');
    await button('Update').click();
    expect(update.asked).toBe(true);
    await expect.element(button('Update')).toHaveAttribute('aria-busy', 'true');
    update.isBusy = true;
    await say('Updating when you are done here.');
    await expect.element(button('Update')).not.toBeInTheDocument();
    update.state = 'held';
    await say('Pitchkin needs an update. Finish here first.');
    update.state = 'stuck';
    await say('Pitchkin needs an update. Close it and open it again.');
  });

  it('that the server is closed, and that there is no network', async () => {
    app.last = { status: 'maintenance', discarded: 0, newOps: 0, gone: [] };
    app.online = false;
    await show();
    await say(
      "Pitchkin is being worked on. You can keep adding things; they'll be sent later.",
      "You're offline. Changes are saved on this phone and sent later.",
    );
    await expectNoAxe(document.body);
  });
});

describe('the banners of the running app', () => {
  let world: World;
  beforeEach(() => {
    world = new World();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    await world.end();
    vi.restoreAllMocks();
  });
  const show = async (
    app: App,
    device: typeof DESK | typeof IPHONE | typeof TAB = DESK,
  ): Promise<() => Promise<void>> => {
    const { unmount } = await render(Banners, {
      ...{ app, update: new ShownUpdate(), leave: { to: () => undefined }, path: '/', device },
    });
    return async () => void (await unmount());
  };
  const GIVEN_UP = "1 change made under another name or account wasn't sent.";

  it('say in a new tab what was given up, until the person puts it away', async () => {
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1));
    world.isOnline = true;
    world.session = null;
    await world.pass(31 * SECOND);
    await app.enter(asks(world, MOM));
    await world.quiet();
    expect(app.discarded).toBe(1);
    await world.stop(app);

    const next = await world.started();
    const hide = await show(next);
    await say(GIVEN_UP);
    await button('Dismiss').click();
    await say();
    await hide();
    await world.stop(next);
    await show(await world.started());
    await moment();
    await say();
  });

  it('keep a notice hidden in the next tab', async () => {
    const since = world.timers.clock.now();
    world.server.config.notices = [{ id: 'one', code: 'info', since, text: 'Back at 6' }];
    const app = await world.started();
    const hide = await show(app);
    await say('Back at 6');
    await button('Dismiss').click();
    await say();
    await hide();
    await world.stop(app);
    const next = await world.started();
    await show(next);
    await vi.waitFor(async () =>
      expect((await next.settings.all()).hiddenNotices).toEqual(['one']),
    );
    await moment();
    await say();
  });

  it("say nothing to a guest of another group's changes that were kept", async () => {
    world.session = GUEST;
    world.server.enter(G, `d:${GUEST.tag}`, 'nobody');
    const app = await world.started();
    // Made by a guest in a group that this phone is not in.
    await app.store.commit({
      outboxPut: [
        queued(createGroup(1, G2), 1, { by: { tag: GUEST.tag, account: null, seat: null } }),
      ].map((item) => ({ ...item, op: { ...addBill(1), g: G2 } })),
    });
    await app.syncNow('visible');
    await world.quiet();
    await world.pass(2 * DAY);
    expect(app.unsent).toMatchObject({ waiting: 0, over24h: false });
    await show(app, TAB);
    await moment();
    expect(shown().join(' ')).not.toMatch(/over a day|only in this browser/);
  });

  it("speak of what is nobody's only after the first answer", async () => {
    const app = await world.started();
    world.session = null;
    await world.pass(31 * SECOND);
    const by = { tag: null, account: null, seat: null };
    await app.store.commit({
      outboxPut: [queued(addBill(1), 1, { by, reason: 'identity' })],
      meta: { wiped: true },
    });
    await until(() => app.unsent.nobodys.count === 1);
    world.before = () => ({ kind: 'offline' });
    await app.enter(asks(world, ANA));
    await show(app);
    await world.pass(3 * SECOND);
    await moment();
    expect(shown().join(' ')).not.toContain("can't tell who made it");
    world.before = () => null;
    await world.pass(60 * SECOND);
    await vi.waitFor(() => expect(shown().join(' ')).toContain("can't tell who made it"));
  });

  /** What a tab says whose only change the server does not take. */
  const ONLY_HERE = '1 change is saved only in this browser. Keep this page open until it is sent.';
  const SOON = 'Pitchkin will try again in a few minutes.';

  it('offer to send only when that sends, and say when Pitchkin does it by itself', async () => {
    const app = await world.started();
    world.before = syncsGet(problem(500, 'internal'));
    await app.create(addBill(1));
    await world.pass(240 * SECOND);
    await show(app, TAB);
    await say(`${ONLY_HERE} ${SOON}`);
    await expect.element(button('Send now')).not.toBeInTheDocument();
    // Once the wait is over the button is back, and a tap sends, long before the clock would.
    world.before = () => null;
    while (app.nextTry > 0) await world.pass(Math.max(app.nextTry - world.timers.clock.now(), 1));
    expect(app.unsent.waiting).toBe(1);
    await say(ONLY_HERE);
    await button('Send now').click();
    await until(() => app.unsent.waiting === 0);
    await say();
  });

  it('say that Pitchkin has to wait also when another tab was told so', async () => {
    const app = await world.started();
    world.before = syncsGet(problem(500, 'internal'));
    await app.create(addBill(1));
    await world.pass(12 * SECOND);
    await show(app, TAB);
    const now = (): number => world.timers.clock.now();
    while (app.nextTry > 0) await world.pass(Math.max(app.nextTry - now(), 1));
    await say(ONLY_HERE);
    await expect.element(button('Send now')).toBeVisible();
    await app.store.commit({ meta: { nextAt: now() + 240 * SECOND } });
    await say(`${ONLY_HERE} ${SOON}`);
    await expect.element(button('Send now')).not.toBeInTheDocument();
    await app.store.commit({ meta: { nextAt: now() + 7_200 * SECOND } });
    await say(`${ONLY_HERE} Pitchkin will try again later.`);
  });

  it('offer nothing that cannot help while the server refuses this version', async () => {
    const app = await world.started();
    world.server.config.min_version = '2.0.0';
    await app.create(addBill(1));
    await world.pass(12 * SECOND);
    await show(app, TAB);
    expect(app.last?.status).toBe('refresh');
    await say(ONLY_HERE);
    await expect.element(button('Send now')).not.toBeInTheDocument();
    // In the short rest after a round it would not be tried again in a few minutes either.
    await app.store.commit({ meta: { nextAt: world.timers.clock.now() + 2 * SECOND } });
    await until(() => app.nextTry > 0);
    await moment();
    expect(shown()).toEqual([ONLY_HERE]);
  });

  it('name the server at work, and no missing network, for a change of yesterday', async () => {
    const app = await world.started();
    world.before = syncsGet(problem(503, 'maintenance'));
    await app.create(addBill(1));
    await world.pass(5 * SECOND);
    world.timers.clock.advance(25 * 3_600 * SECOND);
    await app.syncNow('visible');
    await world.quiet();
    expect(app.unsent.over24h).toBe(true);
    await show(app, TAB);
    await vi.waitFor(() => {
      expect(shown()[0]).toBe(
        "Pitchkin is being worked on. You can keep adding things; they'll be sent later.",
      );
      expect(shown()[1]).toContain(ONLY_HERE);
    });
    expect(shown().join(' ')).not.toContain('Connect to the internet');
  });

  it('are gone with the changes once the network is back', async () => {
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1));
    await show(app, TAB);
    await say(
      '1 change is saved only in this browser. Keep this page open until it is sent.',
      "You're offline. Changes are saved on this phone and sent later.",
    );
    await world.network(true);
    await world.pass(5 * SECOND);
    await say();
    expect(app.identity).toEqual(ANA);
  });
});
