import type { MembershipRow } from '@pitchkin/engine';
import { HOSTILE_TEXT } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../../src/lib/app/app.svelte';
import type { Loss } from '../../../src/lib/app/exits';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import { AppError } from '../../../src/lib/app/error';
import type { NoticesAnswer } from '../../../src/lib/push/browser';
import type { Reply } from '../../../src/lib/sync';
import You from '../../../src/lib/ui/You.svelte';
import {
  addBill,
  createGroup,
  G,
  G2,
  local,
  member,
  seat,
  uuid,
} from '../../node/sync/helpers/make';
import { ShownApp } from '../fixtures/shown-app.svelte';
import { expectNoAxe } from '../ui/axe';
import { expectNoOverflow, find, resetPage, smallTargets } from '../ui/look';
import { GUEST, World } from './tab';

let world: World;
/** The server ends the session, as a sign-out does. */
const signsOut = ({ path }: { path: string }): Reply | null => {
  if (path !== '/api/auth/signout') return null;
  world.session = null;
  return { kind: 'ok', body: {} };
};
beforeEach(async () => {
  localStorage.clear();
  world = new World();
  world.before = signsOut;
  await i18n.use('en');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  vi.restoreAllMocks();
  localStorage.clear();
  resetPage();
});

/** An app that says some things as a test wants them, and the rest as it is. */
const but = (app: App, more: Partial<Record<keyof App, unknown>>): App =>
  new Proxy(app, {
    get: (target, name) => {
      if (name in more) return more[name as keyof App];
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    },
  });
const show = (app: App, isShared = false): ReturnType<typeof render<typeof You>> =>
  render(You, { app, isShared });
const button = (name: string): ReturnType<typeof page.getByRole> =>
  page.getByRole('button', { name, exact: true });
const sheet = (): string =>
  (document.querySelector<HTMLElement>('dialog[open]')?.innerText ?? '').replace(/\s+/g, ' ');
/** Opens the sheet, and waits until it takes taps. */
async function ask(name: string): Promise<void> {
  await button(name).click();
  await expect.poll(sheet).not.toBe('');
  await new Promise((done) => setTimeout(done, 450));
}

describe('an account that one passkey opens', () => {
  const ONLY = 'Only this passkey opens your account. Keep your codes safe.';
  const added = { seq: 7, kind: 'passkey.added', payload: null, at: 1 } as const;

  it('reads so, until another passkey is added', async () => {
    const app = await world.started();
    await show(but(app, { profile: { name: 'Ana', email: null } }));
    await expect.element(page.getByText(ONLY)).toBeVisible();
    await app.store.commit({ events: [added] });
    await expect.element(page.getByText(ONLY)).not.toBeInTheDocument();
  });

  it.each([
    ['an email', { name: 'Ana', email: 'ana@example.com' }, false],
    ['another passkey', { name: 'Ana', email: null }, true],
  ])('does not read so with %s', async (_what, profile, hasOther) => {
    const app = await world.started();
    if (hasOther) await app.store.commit({ events: [added] });
    await show(but(app, { profile }));
    await expect.element(page.getByText('Ana', { exact: true })).toBeVisible();
    await expect.element(page.getByText('Notices')).toBeVisible();
    await new Promise((done) => setTimeout(done, 200));
    expect(document.body.textContent).not.toContain(ONLY);
  });
});

describe('who is here', () => {
  it('is the name and the email of the account', async () => {
    const profile = { name: 'Ana', email: 'ana@example.com' };
    const { container } = await show(but(await world.started(), { profile }));
    await expect.poll(() => container.innerText).toContain('ana@example.com');
    expect(find(container, '.who').innerText).toContain('Ana');
    expect(container.innerText).not.toContain('guest');
    expectNoOverflow(container);
    expect(smallTargets(container)).toEqual([]);
    await expectNoAxe(container);
  });

  it('is a guest, who learns what an account is good for', async () => {
    world.session = GUEST;
    const { container } = await show(await world.started());
    await expect
      .element(page.getByRole('heading', { name: "You're here as a guest" }))
      .toBeVisible();
    expect(container.innerText).toContain('With an account you can start groups of your own.');
    // A sign-in does not bring the groups of a guest to another phone.
    expect(container.innerText).not.toMatch(/keep|every phone/);
    expect(container.querySelector('a[href="/signin"]')?.textContent).toContain('Sign in');
    await expect.element(button('Remove from this phone')).toBeVisible();
    await expectNoAxe(container);
  });

  it.each(HOSTILE_TEXT)('shows a name with $what as text', async ({ text }) => {
    const app = await world.started();
    const { container } = await show(
      but(app, { profile: { name: text, email: text.slice(0, 254) } }),
    );
    await expect.poll(() => container.querySelector('.who')).not.toBeNull();
    const who = find(container, '.who');
    expect(who.querySelectorAll('script, img, a, svg, iframe')).toHaveLength(0);
    expectNoOverflow(container);
  });
});

describe('the look and the language', () => {
  it('counts at once and is remembered', async () => {
    const app = await world.started();
    await show(app);
    await page.getByRole('radio', { name: 'Dark' }).click();
    expect(document.documentElement.dataset['theme']).toBe('dark');
    await expect.poll(async () => (await app.settings.all()).theme).toBe('dark');
    await page.getByRole('radio', { name: 'Same as the phone' }).first().click();
    expect(document.documentElement.dataset['theme']).toBeUndefined();
    await expect.poll(async () => (await app.settings.all()).theme).toBe('system');
  });

  it('counts also when the phone cannot remember it, and says so', async () => {
    const app = await world.started();
    vi.spyOn(app.settings, 'set').mockRejectedValue(new Error('full'));
    const { container } = await show(app);
    await page.getByRole('radio', { name: 'Dark' }).click();
    await expect.poll(() => container.innerText).toContain("This phone couldn't keep that.");
    await expect.element(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });
});

describe('the notices of this phone', () => {
  const SAID: Record<Exclude<NoticesAnswer, 'on' | 'dismissed'>, string> = {
    denied: "Notices are turned off in this phone's settings.",
    install_first: 'Add Pitchkin to your Home Screen first.',
    unsupported: "This browser can't show notices.",
    offline: "They start as soon as you're online.",
    not_yet:
      "This phone still gets the notices of whoever used it before you. Try again when you're online.",
  };
  const status = (container: Element): string =>
    container.querySelector<HTMLElement>('.said')?.innerText.trim() ?? '';

  it.each(Object.entries(SAID))('says what %s means', async (answer, words) => {
    const app = await world.started();
    const { container } = await show(
      but(app, { hasNotices: () => false, turnOnNotices: () => Promise.resolve(answer) }),
    );
    await page.getByRole('switch').click();
    await expect.poll(() => status(container)).toBe(words);
  });

  it.each(['on', 'dismissed'])('says nothing after %s', async (answer) => {
    const app = await world.started();
    const turnOnNotices = vi.fn(() => Promise.resolve(answer));
    const { container } = await show(but(app, { hasNotices: () => false, turnOnNotices }));
    await page.getByRole('switch').click();
    await vi.waitFor(() => expect(turnOnNotices).toHaveBeenCalledOnce());
    await expect.element(page.getByRole('switch')).not.toHaveAttribute('aria-busy');
    expect(status(container)).toBe('');
  });

  it('are asked for in the tap itself, or the browser would not ask', async () => {
    const app = await world.started();
    let isInTap = false;
    let wasInTap = false;
    const { container } = await show(
      but(app, {
        hasNotices: () => false,
        turnOnNotices: () => {
          wasInTap = isInTap;
          return Promise.resolve('on');
        },
      }),
    );
    await expect.element(page.getByRole('switch')).toBeVisible();
    isInTap = true;
    find(container, '[role="switch"]').click();
    isInTap = false;
    expect(wasInTap).toBe(true);
  });

  it('show that they are at work, and go back when it fails', async () => {
    const app = await world.started();
    let fail = (): void => undefined;
    const turnOnNotices = (): Promise<never> =>
      new Promise((_, reject) => (fail = () => reject(new AppError('not_ready'))));
    const { container } = await show(but(app, { hasNotices: () => false, turnOnNotices }));
    const input = page.getByRole('switch');
    await input.click();
    await expect.element(input).toHaveAttribute('aria-busy', 'true');
    await expect.element(input).toBeChecked();
    fail();
    await expect.element(input).not.toBeChecked();
    expect(status(container)).toBe("This phone couldn't keep that. Try again.");
  });

  it('are turned off again, and looked at anew when the page is seen', async () => {
    const app = await world.started();
    let isOn = true;
    const turnOffNotices = vi.fn(() => Promise.resolve());
    await show(but(app, { hasNotices: () => isOn, turnOffNotices }));
    await expect.element(page.getByRole('switch')).toBeChecked();
    isOn = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await expect.element(page.getByRole('switch')).not.toBeChecked();
    isOn = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await expect.element(page.getByRole('switch')).toBeChecked();
    await page.getByRole('switch').click();
    expect(turnOffNotices).toHaveBeenCalledOnce();
  });

  it('are not offered to a guest, for whom there are none yet', async () => {
    world.session = GUEST;
    const { container } = await show(await world.started());
    await expect.element(page.getByRole('radio', { name: 'Dark' })).toBeVisible();
    expect(container.querySelector('[role="switch"]')).toBeNull();
    expect(container.innerText).not.toContain('Notices');
  });
});

describe('signing out', () => {
  const loss = (waiting: number, blocked = 0): Partial<Record<keyof App, unknown>> => ({
    unsent: {
      ...{ waiting, blocked, oldest: null, over24h: false },
      ...{ kept: 0, keptGuest: 0, nobodys: { count: 0, oldest: null } },
    },
  });

  it('with nothing waiting says what goes, and goes to the start', async () => {
    world.home = vi.fn();
    const app = await world.started();
    await show(app);
    await ask('Sign out');
    expect(sheet()).toContain('This removes everything Pitchkin keeps on this phone.');
    expect(sheet()).toContain(
      "Your browser's history can still open the groups you joined by link.",
    );
    expect(sheet()).not.toContain('sent');
    expect(sheet()).not.toContain('Safari');
    await expectNoAxe(document.body);
    await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
    await vi.waitFor(() => expect(world.home).toHaveBeenCalledOnce());
  });

  it('stays busy while the start is loading, so that a second tap says nothing false', async () => {
    const app = await world.started();
    const signOut = vi.fn(() => Promise.resolve({ ended: 'online' }));
    await show(but(app, { signOut }));
    await ask('Sign out');
    const go = page.getByRole('dialog').getByRole('button', { name: 'Sign out' });
    await go.click();
    await vi.waitFor(() => expect(signOut).toHaveBeenCalledOnce());
    await new Promise((done) => setTimeout(done, 50));
    await expect.element(go).toHaveAttribute('aria-disabled', 'true');
    expect(sheet()).not.toContain("didn't work");
  });

  it.each([
    [1, "1 change hasn't been sent. Sign out anyway, or wait until you're online?"],
    [3, "3 changes haven't been sent. Sign out anyway, or wait until you're online?"],
  ])('asks about %d that wait, and keeps them after Wait', async (n, question) => {
    const app = await world.started();
    await show(app);
    await world.network(false);
    await app.create(createGroup(1, G2));
    for (let i = 1; i < n; i += 1) await app.create({ ...addBill(i + 1), g: G2 });
    await vi.waitFor(() => expect(app.unsent.waiting).toBe(n));
    await ask('Sign out');
    expect(sheet()).toContain(question);
    expect(sheet()).toContain("What hasn't been sent would be lost for good.");
    await button('Wait').click();
    await expect.poll(sheet).toBe('');
    expect(app.phase).toBe('ready');
    expect(app.unsent.waiting).toBe(n);
  });

  it('counts what is kept, and what nobody can say the maker of', async () => {
    const app = await world.started();
    const unsent = {
      ...{ waiting: 0, blocked: 1, oldest: null, over24h: false },
      ...{ kept: 2, keptGuest: 0, nobodys: { count: 4, oldest: null } },
    };
    await show(but(app, { unsent }));
    await ask('Sign out');
    expect(sheet()).toContain("7 changes couldn't be sent and will be lost.");
  });

  it('counts what was refused together with what waits', async () => {
    const app = await world.started();
    await show(but(app, loss(2, 1)));
    await ask('Sign out');
    expect(sheet()).toContain("3 changes haven't been sent.");
  });

  it.each([
    [1, "1 change couldn't be sent and will be lost. Sign out anyway?"],
    [2, "2 changes couldn't be sent and will be lost. Sign out anyway?"],
  ])('asks about %d that the server refused', async (n, question) => {
    const app = await world.started();
    await show(but(app, loss(0, n)));
    await ask('Sign out');
    expect(sheet()).toContain(question);
    await button('Go back').click();
    await expect.poll(sheet).toBe('');
  });

  it('asks again when more would be lost than it said, and passes on what it says', async () => {
    const app = await world.started();
    const answers: unknown[] = [{ ask: { waiting: 0, blocked: 4 } }, { ended: 'online' }];
    const signOut = vi.fn<(known: Loss) => Promise<unknown>>(() =>
      Promise.resolve(answers.shift()),
    );
    await show(but(app, { ...loss(1), signOut }));
    await ask('Sign out');
    await button('Sign out anyway').click();
    await expect.poll(sheet).toContain("4 changes couldn't be sent and will be lost.");
    // The answer to the first question is none to the second.
    expect(signOut).toHaveBeenCalledTimes(1);
    await button('Sign out anyway').click();
    await vi.waitFor(() => expect(signOut).toHaveBeenCalledTimes(2));
    expect(signOut.mock.calls.map(([known]) => known)).toEqual([
      { waiting: 1, blocked: 0 },
      { waiting: 0, blocked: 4 },
    ]);
  });

  it('goes by what is seen again once that changes under the open sheet', async () => {
    const real = await world.started();
    const shown = new ShownApp(real.settings);
    const app = Object.assign(shown, {
      ...{ store: real.store, profile: null, hasNotices: () => false },
      signOut: () => Promise.resolve({ ask: { waiting: 4, blocked: 0 } }),
    });
    shown.unsent = { ...shown.unsent, waiting: 1 };
    await show(app.asApp);
    await ask('Sign out');
    await button('Sign out anyway').click();
    await expect.poll(sheet).toContain('4 changes');
    // Another tab adds one, and this one hears of it.
    shown.unsent = { ...shown.unsent, waiting: 5 };
    await expect.poll(sheet).toContain("5 changes haven't been sent.");
  });

  it('takes no second tap for an answer to the question that has just changed', async () => {
    const app = await world.started();
    const signOut = vi.fn(() => Promise.resolve({ ask: { waiting: 4, blocked: 0 } }));
    await show(but(app, { ...loss(1), signOut }));
    await ask('Sign out');
    await button('Sign out anyway').click();
    await expect.poll(sheet).toContain('4 changes');
    find(document.body, 'dialog[open] .actions > :last-child').click();
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('cannot be closed while the phone is being signed out', async () => {
    const app = await world.started();
    let fail = (): void => undefined;
    const signOut = (): Promise<never> =>
      new Promise((_, reject) => (fail = () => reject(new AppError('not_ready'))));
    await show(but(app, { signOut }));
    await ask('Sign out');
    await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
    await button('Go back').click();
    await new Promise((done) => setTimeout(done, 50));
    expect(sheet()).not.toBe('');
    fail();
    await expect.poll(sheet).toContain("That didn't work");
    await button('Go back').click();
    await expect.poll(sheet).toBe('');
  });

  it('says so when it could not begin, and can be tried again', async () => {
    const app = await world.started();
    const signOut = vi.fn(() => Promise.reject(new AppError('not_ready')));
    await show(but(app, { signOut }));
    await ask('Sign out');
    const go = page.getByRole('dialog').getByRole('button', { name: 'Sign out' });
    await go.click();
    await expect.poll(sheet).toContain("That didn't work, and nothing was removed.");
    await go.click();
    await vi.waitFor(() => expect(signOut).toHaveBeenCalledTimes(2));
    await expect.element(go).not.toHaveAttribute('aria-disabled');
    // Whoever opens it anew has not tried yet.
    await button('Go back').click();
    await expect.poll(sheet).toBe('');
    await ask('Sign out');
    expect(sheet()).not.toContain("That didn't work");
  });

  /** An app with these groups on the phone. */
  const holding = (app: App, groups: Partial<MembershipRow>[]): App =>
    but(app, {
      store: {
        groups: () =>
          Promise.resolve(
            groups.map((row, n) =>
              local(uuid('group', n + 1), { member: member(uuid('group', n + 1), row) }),
            ),
          ),
      },
    });
  const OWN = { via: 'account' } as const;
  const OPEN = { via: 'guest', link_secret: 'L'.repeat(22), deleted_at: null } as const;
  const SHUT = { ...OPEN, link_secret: null };
  const GONE = { ...OPEN, deleted_at: 1 };
  const EVERYTHING = 'This removes everything Pitchkin keeps on this phone.';
  const PASSKEY =
    "A passkey you made on this phone stays in the phone's own passwords. If the phone isn't yours, remove it there.";

  it.each([
    ['no group', [], `${EVERYTHING}`],
    [
      'one with a link',
      [OPEN],
      'This removes 1 group from this phone. You can come back to it with its link.',
    ],
    [
      'two with links',
      [OPEN, OPEN],
      'This removes 2 groups from this phone. You can come back to them with their links.',
    ],
    [
      'one without a link',
      [SHUT],
      'This removes 1 group from this phone. It has no link now. To come back, you need a new one from someone in the group.',
    ],
    [
      'some of each kind',
      [OPEN, OPEN, SHUT, SHUT, GONE],
      'This removes 5 groups from this phone. You can come back to 2 of them with their links. 2 of them have no link now. To come back, you need new ones from someone in the groups.',
    ],
    ['one that was deleted', [GONE], 'This removes 1 group from this phone.'],
  ])('tells a guest with %s what is true of them', async (_what, groups, words) => {
    world.session = GUEST;
    await show(holding(await world.started(), groups));
    await ask('Remove from this phone');
    // A guest has no passkey.
    await expect.poll(sheet).toContain(`${words} Your browser's history`);
  });

  it.each([
    ['groups of their own', [OWN, OWN], 'Your groups are there again when you sign in.'],
    // There is nothing to say then, and no promise of groups to give.
    ['no group', [], ''],
    ['only one by link that was deleted', [GONE], ''],
    [
      'two by link, one of them deleted',
      [OPEN, GONE],
      "The group you joined by link isn't there again when you sign in. You can come back to it with its link.",
    ],
    [
      'one of their own beside two by link, one of them deleted',
      [OWN, OPEN, GONE],
      'Your groups are there again when you sign in, but not the one you joined by link. You can come back to it with its link.',
    ],
    [
      'one of each',
      [OWN, OPEN],
      'Your groups are there again when you sign in, but not the one you joined by link. You can come back to it with its link.',
    ],
    [
      'some by link',
      [OWN, OPEN, SHUT],
      'Your groups are there again when you sign in, but not the 2 you joined by link. You can come back to 1 of them with its link. 1 of them has no link now. To come back, you need a new one from someone in the group.',
    ],
    [
      'only one by link',
      [OPEN],
      "The group you joined by link isn't there again when you sign in. You can come back to it with its link.",
    ],
    ['one by link that was deleted', [OWN, GONE], 'Your groups are there again when you sign in.'],
  ])('tells an account with %s what is true of them', async (_what, groups, words) => {
    await show(holding(await world.started(), groups));
    await ask('Sign out');
    await expect.poll(sheet).toContain([EVERYTHING, words, PASSKEY].filter(Boolean).join(' '));
  });

  it('tells what holds for the phone before what holds for one that is not theirs', async () => {
    await show(await world.started(), true);
    await ask('Sign out');
    const [shared, passkey] = ['Pitchkin in Safari and on your', PASSKEY].map((words) =>
      sheet().indexOf(words),
    );
    expect(shared).toBeGreaterThan(0);
    expect(passkey).toBeGreaterThan(shared ?? 0);
  });

  it('says nothing of the groups before the phone has read them', async () => {
    world.session = GUEST;
    const app = await world.started();
    let read: (groups: unknown[]) => void = () => undefined;
    const groups = (): Promise<unknown> => new Promise((done) => (read = done));
    await show(but(app, { store: { groups } }));
    await ask('Remove from this phone');
    expect(sheet()).not.toContain('This removes');
    read([local()]);
    await expect.poll(sheet).toContain('This removes 1 group from this phone.');
  });

  it('tells a guest which groups go, and gives the focus back', async () => {
    world.session = GUEST;
    world.server.addName(G, seat(3), 'Bo');
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    const app = await world.started();
    await show(app);
    await ask('Remove from this phone');
    await expect.poll(sheet).toContain('This removes 1 group from this phone.');
    await userEvent.keyboard('{Escape}');
    await expect.poll(sheet).toBe('');
    await expect.element(button('Remove from this phone')).toHaveFocus();
  });

  it('says what becomes of the other Pitchkin where the two may be signed in together', async () => {
    await show(await world.started(), true);
    await ask('Sign out');
    expect(sheet()).toContain(
      "Pitchkin in Safari and on your Home Screen can be signed in separately. Open the other one afterwards: if it still shows your groups, do the same there. If they are signed in together, what the other one hasn't sent is lost.",
    );
  });
});
