import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { opened, type Link } from '../../../src/lib/app/links';
import { watchForms } from '../../../src/lib/app/typing';
import { update as realUpdate } from '../../../src/lib/app/update.svelte';
import { PitchkinDb } from '../../../src/lib/db/schema';
import { SettingsStore } from '../../../src/lib/db/settings';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import Failed from '../../../src/lib/ui/Failed.svelte';
import { deleteDatabase, newName } from '../db/names';
import FrameHost from '../fixtures/FrameHost.svelte';
import { ShownApp, ShownUpdate } from '../fixtures/shown-app.svelte';
import { expectNoAxe } from '../ui/axe';
import { expectNoOverflow, find, smallTargets } from '../ui/look';

const GROUP: Link = {
  ...{ kind: 'group', id: '0199f2a0-0000-7000-a000-000000000001', secret: 'k'.repeat(22) },
};
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const heading = (name: string): ReturnType<typeof page.getByRole> =>
  page.getByRole('heading', { level: 1, name, exact: true });
const button = (name: string): ReturnType<typeof page.getByRole> =>
  page.getByRole('button', { name, exact: true });
const text = (): string => document.body.textContent ?? '';

let db: PitchkinDb;
let app: ShownApp;
let update: ShownUpdate;
const open = vi.fn<(link: Link) => void>();
const to = vi.fn<(path: string) => void>();

beforeAll(() => {
  watchForms();
});
beforeEach(async () => {
  await i18n.use('en');
  db = new PitchkinDb(newName());
  await db.open();
  app = new ShownApp(new SettingsStore(db));
  update = new ShownUpdate();
});
afterEach(async () => {
  vi.restoreAllMocks();
  open.mockReset();
  to.mockReset();
  db.close();
  await deleteDatabase(db.name);
});

type Shown = Awaited<ReturnType<typeof render<typeof FrameHost>>>;
/** Shows the frame around a screen with a form. */
const show = (path = '/', with_: Pick<typeof realUpdate, 'state'> = update): Promise<Shown> =>
  render(FrameHost, {
    ...{ app: app.asApp, update: with_ as never, leave: { open, to }, path },
  });

describe('the frame', () => {
  it('shows nothing for a moment while the app starts, and then says that it does', async () => {
    app.phase = 'booting';
    await show();
    await wait(200);
    expect(text().trim()).toBe('');
    await expect.element(page.getByText('Loading')).toBeVisible();
    app.phase = 'ready';
    await expect.element(heading('The screen')).toBeVisible();
    expect(text()).not.toContain('Loading');
  });

  it('shows somebody who is not signed in the welcome screen', async () => {
    app.phase = 'signed_out';
    const { rerender } = await show('/you');
    await expect.element(heading('Pitchkin')).toBeVisible();
    expect(text()).toContain('Share costs with friends. No ads, no limits.');
    expect(document.querySelector('nav [aria-current]')).toBeNull();
    await rerender({ path: '/signin' });
    await expect.element(heading('The screen')).toBeVisible();
  });

  it('shows the tabs of an account and of a guest, on the screens that have them', async () => {
    const { rerender } = await show('/activity');
    const tabs = (): (string | undefined)[] =>
      [...document.querySelectorAll('nav a')].map((each) => each.textContent?.trim());
    expect(tabs()).toEqual(['Groups', 'Friends', 'Activity', 'You']);
    expect(find(document.body, '[aria-current="page"]').textContent?.trim()).toBe('Activity');
    app.identity = { tag: 'tag', account: null };
    await vi.waitFor(() => expect(tabs()).toEqual(['Groups', 'Activity', 'You']));
    await rerender({ path: '/g/some-id' });
    expect(find(document.body, '[aria-current="page"]').textContent?.trim()).toBe('Groups');
    await rerender({ path: '/new' });
    expect(tabs()).toEqual([]);
  });

  it('keeps a form on the screen when the session ends, until it is left', async () => {
    const { rerender } = await show('/new', realUpdate);
    const field = page.getByRole('textbox', { name: 'What' });
    await field.fill('Dinner');
    Object.assign(app, { phase: 'signed_out', reason: 'expired', identity: null });
    await expect
      .element(page.getByRole('alert'))
      .toHaveTextContent("What you typed here can't be saved. Copy it if you need it.");
    await expect.element(field).toHaveValue('Dinner');
    await field.fill('');
    await expect.element(heading('Pitchkin')).toBeVisible();
    await expect.element(page.getByRole('status')).toHaveTextContent("Sign in or open the group's");
    await rerender({ path: '/' });
    await expect.element(heading('Pitchkin')).toBeVisible();
  });

  it('keeps the recovery codes on the screen when the phone is signed out from elsewhere', async () => {
    update.hasCodes = true;
    await show('/i/owner');
    for (const phase of ['signed_out', 'ending', 'ended'] as const) {
      app.phase = phase;
      await wait(100);
      await expect.element(heading('The screen')).toBeVisible();
    }
    // Once the person is done with them the frame says what has happened.
    update.hasCodes = false;
    await expect.element(heading('The screen')).not.toBeInTheDocument();
  });

  it('says once at the start to an account that it may have no codes', async () => {
    const at = app.time;
    const note = { by: 'passkey', invite: 'one', key: 'key', account: 'someone', at } as const;
    await app.settings.set({ codesUnseen: [note] });
    app.phase = 'booting';
    await show('/');
    app.phase = 'ready';
    await expect.element(page.getByText(/^You may not have your recovery codes/)).toBeVisible();
    await button('Dismiss').click();
    await expect.element(page.getByText(/^You may not have your/)).not.toBeInTheDocument();
  });

  it('says nothing else beside the codes', async () => {
    app.online = false;
    app.phase = 'ready';
    await show('/');
    await vi.waitFor(() => expect(document.querySelector('.banner')).not.toBeNull());
    update.hasCodes = true;
    await vi.waitFor(() => expect(document.querySelector('.banner')).toBeNull());
  });

  it('says it also to somebody whose sign-up is found later', async () => {
    app.phase = 'ready';
    await show('/');
    await expect.element(heading('The screen')).toBeVisible();
    await wait(100);
    const at = app.time;
    const note = { by: 'passkey', invite: 'one', key: 'key', account: 'someone', at } as const;
    await app.settings.set({ codesUnseen: [note] });
    app.lostCodes = 1;
    await expect.element(page.getByText(/^You may not have your recovery codes/)).toBeVisible();
  });

  it('does not take what is typed into the welcome screen for such a form', async () => {
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('');
    app.phase = 'signed_out';
    await show('/new', realUpdate);
    await button('Paste a link').click();
    await page.getByRole('textbox', { name: 'Link' }).fill('no link');
    app.reason = 'expired';
    await wait(100);
    // The sheet would be another one, and empty, if the screen had come and gone.
    await expect.element(page.getByRole('textbox', { name: 'Link' })).toHaveValue('no link');
    expect(text()).not.toContain('Copy it if you need it');
  });

  it('gives the focus to the heading of the screen that takes the place of another', async () => {
    await show('/');
    await expect.element(heading('The screen')).toBeVisible();
    expect(document.activeElement).toBe(document.body);
    app.phase = 'signed_out';
    await expect.element(heading('Pitchkin')).toHaveFocus();
  });

  it('is as high as the page, with banners and without them', async () => {
    const { container } = await show('/privacy');
    const page_ = document.documentElement;
    const top = (): number => find(container, 'main').getBoundingClientRect().top;
    expect(page_.scrollHeight).toBe(page_.clientHeight);
    expect(top()).toBe(0);
    app.online = false;
    await vi.waitFor(() => expect(top()).toBeGreaterThan(40));
    expect(page_.scrollHeight).toBe(page_.clientHeight);
    expectNoOverflow(container);
  });

  it('asks the browser once to keep what the app stores, when somebody is here', async () => {
    const persist = vi.spyOn(navigator.storage, 'persist').mockResolvedValue(false);
    app.phase = 'signed_out';
    await show('/');
    await wait(50);
    expect(persist).not.toHaveBeenCalled();
    app.phase = 'ready';
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    app.phase = 'signed_out';
    await expect.element(heading('Pitchkin')).toBeVisible();
    app.phase = 'ready';
    await expect.element(heading('The screen')).toBeVisible();
    await wait(50);
    expect(persist).toHaveBeenCalledOnce();
  });
});

describe('the welcome screen', () => {
  beforeEach(() => {
    app.phase = 'signed_out';
  });
  const copied = (what: string | Error): void => {
    const read = vi.spyOn(navigator.clipboard, 'readText');
    if (typeof what === 'string') read.mockResolvedValue(what);
    else read.mockRejectedValue(what);
  };
  const url = `${__PK_CONFIG__.origin}/g/${GROUP.id}#${GROUP.secret}`;

  it('has the ways in, and reads the clipboard only for a tap', async () => {
    const read = vi.spyOn(navigator.clipboard, 'readText');
    const { container } = await show();
    const links = [...container.querySelectorAll('a')].map((each) => each.getAttribute('href'));
    expect(links).toEqual(['/signin', '/privacy', '/help/safety']);
    expect(text()).toContain('New here? Open the link or the invite a friend sent you.');
    expect(read).not.toHaveBeenCalled();
    expect(smallTargets(container)).toEqual([]);
    expectNoOverflow(container);
    await expectNoAxe(container);
  });

  it('opens a link that was copied with a whole message', async () => {
    copied(`Join us here: ${url} see you`);
    await show();
    await button('Paste a link').click();
    await vi.waitFor(() => expect(open.mock.calls).toEqual([[GROUP]]));
    expect(page.getByRole('dialog').elements()).toEqual([]);
  });

  it('asks for the link when the browser gives nothing', async () => {
    copied(new DOMException('no', 'NotAllowedError'));
    await show();
    await button('Paste a link').click();
    const field = page.getByRole('textbox', { name: 'Link' });
    await expect.element(field).toBeVisible();
    expect(text()).not.toContain("That isn't a Pitchkin link.");
    await field.fill('https://example.com/g/1');
    await userEvent.keyboard('{Enter}');
    await expect.element(page.getByText("That isn't a Pitchkin link.")).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    await field.fill(url);
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(open.mock.calls).toEqual([[GROUP]]));
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
  });

  it('says that something else was copied, and never shows it', async () => {
    copied('my secret note');
    await show();
    await button('Paste a link').click();
    await expect.element(page.getByText("That isn't a Pitchkin link.")).toBeVisible();
    await expect.element(page.getByRole('textbox', { name: 'Link' })).toHaveValue('');
    expect(text()).not.toContain('my secret note');
  });

  it("asks a guest whose changes are still here for the group's link", async () => {
    app.unsent = { ...app.unsent, kept: 2, keptGuest: 2 };
    await show();
    await expect.element(button("Open the group's link again")).toBeVisible();
    expect(text()).not.toContain('Paste a link');
  });

  it('asks an account whose changes are still here to sign in, before anything else', async () => {
    app.unsent = { ...app.unsent, kept: 2, keptGuest: 0 };
    await show();
    await expect.element(button('Paste a link')).toBeVisible();
    expect(text()).not.toContain("Open the group's link again");
  });

  it('forgets the text of last time when the link is asked for again', async () => {
    copied('');
    await show();
    await button('Paste a link').click();
    const field = page.getByRole('textbox', { name: 'Link' });
    await field.fill('https://example.com/g/1');
    await wait(450);
    await button('Close').click();
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await button('Paste a link').click();
    await expect.element(field).toHaveValue('');
  });
});

describe('the screen after a sign-out', () => {
  beforeEach(() => {
    app.phase = 'ended';
  });

  it('says that another phone did it, and what is lost', async () => {
    Object.assign(app, { reason: 'revoked', lost: 2 });
    const { container } = await show('/g/some-id');
    await expect.element(heading("You're signed out")).toBeVisible();
    expect(text()).toContain(
      'This phone was signed out. Everything Pitchkin kept here was removed.',
    );
    expect(text()).toContain("2 changes that hadn't been sent were removed too.");
    expect(text()).toContain(
      "Your browser's history can still open the groups you joined by link.",
    );
    await expectNoAxe(container);
  });

  it.each([
    ['other_tab', false, 'You signed out in another tab.'],
    ['other_tab', true, 'Signing out finishes when you close the other tabs with Pitchkin.'],
    [
      'offline',
      true,
      "Signing out finishes when you open Pitchkin on this phone while you're online.",
    ],
    ['unfinished', false, 'This phone could not finish signing out.'],
    ['emptied', false, 'This browser removed everything Pitchkin kept here.'],
  ] as const)('says of %s (pending: %s): %s', async (reason, pending, words) => {
    Object.assign(app, { reason, pending, online: false });
    await show();
    await vi.waitFor(() => expect(text()).toContain(words));
    const titles = { unfinished: 'Not signed out yet', emptied: "Pitchkin's storage was emptied" };
    const title = reason in titles ? titles[reason as keyof typeof titles] : "You're signed out";
    await expect.element(heading(title)).toBeVisible();
    expect(text()).not.toContain('removed too');
    // This screen says all that there is to say.
    expect(document.querySelector('.banner')).toBeNull();
  });

  it('says also of a single change that it is lost', async () => {
    Object.assign(app, { reason: 'revoked', lost: 1 });
    await show();
    await vi.waitFor(() =>
      expect(text()).toContain("1 change that hadn't been sent was removed too."),
    );
  });

  it('goes on only with a network', async () => {
    Object.assign(app, { reason: 'offline', pending: true, online: false });
    await show();
    await expect.element(button('Continue')).toBeDisabled();
    app.online = true;
    await expect.element(button('Continue')).toBeEnabled();
  });
});

describe('the screen of an app that cannot start', () => {
  it('says why, what is still here, and that there is a new version', async () => {
    Object.assign(app, { phase: 'broken', reason: 'storage', stranded: 2 });
    update.state = 'ready';
    const { container } = await show();
    await expect.element(heading("Pitchkin can't start")).toBeVisible();
    expect(text()).toContain("2 changes that haven't been sent are still on this phone.");
    expect(text()).toContain('A new version is ready.');
    await expectNoAxe(container);
    await button('Load it again').click();
    expect(update.asked).toBe(true);
    app.reason = 'locks';
    app.stranded = null;
    await vi.waitFor(() => expect(text()).toContain('This browser lacks something'));
    expect(text()).toContain("Changes that haven't been sent may still be on this phone.");
    app.stranded = 0;
    await vi.waitFor(() => expect(text()).not.toContain("Don't delete"));
  });
});

describe('the error screen', () => {
  it('leads home, or loads a page again of which a part did not come', async () => {
    const reload = vi.fn(() => Promise.resolve());
    const { container, rerender } = await render(Failed, { why: 'nowhere', reload });
    await expect.element(heading("There's nothing here")).toBeVisible();
    expect(find(container, 'a').getAttribute('href')).toBe('/');
    expect(find(container, 'a').textContent.trim()).toBe('Back to Pitchkin');
    expect(text()).toContain('The link may be old or incomplete.');
    await rerender({ why: undefined });
    await expect.element(heading('Something went wrong')).toBeVisible();
    expect(text()).not.toContain('The link may be old');
    expect(find(container, 'a').getAttribute('href')).toBe('/');
    // A page beside the screen for joining may fail too, and the start would forget the link.
    opened.put(GROUP);
    await expect.poll(() => find(container, 'a').getAttribute('href')).toBe(`/g/${GROUP.id}`);
    opened.clear();
    await rerender({ why: 'old' });
    await expect.element(heading("This part couldn't be loaded.")).toBeVisible();
    await button('Try again').click();
    expect(reload).toHaveBeenCalledOnce();
    await expectNoAxe(container);
  });

  it("leads to the start from the open link's own screen, and not to what has just failed", async () => {
    const before = location.href;
    history.replaceState(history.state, '', `/g/${GROUP.id}`);
    opened.put(GROUP);
    try {
      const { container } = await render(Failed, { reload: () => Promise.resolve() });
      await expect.element(heading('Something went wrong')).toBeVisible();
      expect(find(container, 'a').getAttribute('href')).toBe('/');
    } finally {
      opened.clear();
      history.replaceState(history.state, '', before);
    }
  });
});
