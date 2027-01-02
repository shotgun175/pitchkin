import type { GoneReason, PhoneOp } from '@pitchkin/engine';
import { HOSTILE_TEXT } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../src/lib/app/app.svelte';
import { update } from '../../src/lib/app/update.svelte';
import { watchForms } from '../../src/lib/app/typing';
import { i18n } from '../../src/lib/i18n/index.svelte';
import type { OutboxReason } from '../../src/lib/sync';
import Group from '../../src/lib/ui/Group.svelte';
import GroupSettings from '../../src/lib/ui/GroupSettings.svelte';
import NewGroup from '../../src/lib/ui/NewGroup.svelte';
import { addBill, addSeat, createGroup, G, G2, seat, uuid } from '../node/sync/helpers/make';
import { ANA } from '../node/sync/helpers/phone';
import { GUEST, problem, World } from './app/tab';
import { expectNoAxe } from './ui/axe';
import { expectNoOverflow, smallTargets } from './ui/look';

const SECRET = 'L'.repeat(22);
let world: World;
let went: string[];
let stopForms: () => void;
const leave = {
  open: (): void => undefined,
  done: (path: string): void => void went.push(path),
};
beforeEach(async () => {
  world = new World();
  went = [];
  stopForms = watchForms();
  await i18n.use('en');
  await page.viewport(390, 664);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  stopForms();
  await world.end();
  vi.restoreAllMocks();
});

const showGroup = (app: App, g = G): ReturnType<typeof render<typeof Group>> =>
  render(Group, { app, leave, g });
const showSettings = (app: App, g = G): ReturnType<typeof render<typeof GroupSettings>> =>
  render(GroupSettings, { app, leave, g });
const button = (name: string | RegExp): ReturnType<typeof page.getByRole> =>
  page.getByRole('button', { name, exact: true });
/** The words of each person, from the top. */
const rows = (): string[] =>
  [...document.querySelectorAll('main li')].map((each) =>
    (each as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
  );
const text = (): string => document.body.innerText.replace(/\s+/g, ' ');
/** Waits for a sentence. It may come only after a round, which takes long in WebKit on Windows. */
const says = (words: string): Promise<void> =>
  vi.waitFor(() => expect(text()).toContain(words), { timeout: 10_000 });
/** The form of a field. A test that sends it itself goes past the button, which is off while something is saved. */
const formOf = (of: ReturnType<typeof page.getByRole>): HTMLFormElement =>
  (of.element() as HTMLInputElement).form as HTMLFormElement;
/** Lets a sheet hear taps, and a second tap be no longer one of two in a row. */
const rest = (): Promise<void> => new Promise((done) => setTimeout(done, 750));

/** Holds the answers of the server back until the function that it gives is called. */
function slow(): () => void {
  let letGo = (): void => undefined;
  const over = new Promise<null>((done) => (letGo = () => done(null)));
  world.before = () => over;
  return letGo;
}
/** Has the server refuse what is in the queue, by the number of its op. */
async function refuse(app: App, n: number, reason: OutboxReason): Promise<void> {
  const item = (await app.store.outbox()).find(({ id }) => id === uuid('op', n));
  if (item === undefined) throw new Error('there is no such item');
  await app.store.commit({ outboxPut: [{ ...item, reason, tries: 1 }] });
}
/** An app without a network that holds changes. */
async function holding(...ops: PhoneOp[]): Promise<App> {
  const app = await world.started();
  await world.network(false);
  for (const op of ops) await app.create(op);
  return app;
}

describe('the screen of a group', () => {
  it('lists its people, whoever is here first', async () => {
    const app = await world.started();
    const { container } = await showGroup(app);
    await vi.waitFor(() => expect(rows()).toEqual(['Ana You', 'Bruno']));
    expect(container.querySelector('h1')?.textContent).toBe('Book club');
    expect(container.querySelector('h1 [data-raw]')).not.toBeNull();
    expect(text()).toContain('Bills are coming in the next version.');
    expect(text()).not.toContain('Not sent yet');
    expect(container.innerHTML).not.toContain(SECRET);
    await expect.element(page.getByRole('link', { name: 'Settings' })).toBeVisible();
    expectNoOverflow(container);
    expect(smallTargets(container)).toEqual([]);
    await expectNoAxe(container);
  });

  it('marks who waits, who was refused and who has an account', async () => {
    const app = await holding(
      addSeat(1, seat(21), { name: 'Cleo' }),
      addSeat(2, seat(22), { name: 'Dario' }),
    );
    world.server.write(G, {
      ...{ id: uuid('op', 90), kind: 'seat.claim', entityKind: 'seat', entityId: seat(2) },
      state: { name: 'Bruno', st: 'active', acct: uuid('account', 2) },
    });
    const { container } = await showGroup(app);
    await vi.waitFor(() => expect(rows()).toContain('Cleo Not sent yet'));
    // One place tells it, however many wait.
    expect(container.querySelectorAll('[role=status] small')).toHaveLength(1);
    await refuse(app, 2, 'seat_cap');
    await vi.waitFor(() =>
      expect(rows()[3]).toBe(
        "Dario Couldn't be sent This group has no room for another name. Make a new group for more people. Send again Remove",
      ),
    );
    expect(container.querySelectorAll('[role=status] small')).toHaveLength(1);
    await expectNoAxe(container);
    expectNoOverflow(container);
    await world.network(true);
    await world.pass(5_000);
    await vi.waitFor(() => expect(rows()).toContain('Bruno Has an account'));
  });

  it('says what a guest can do when there is no room, and holds no number', async () => {
    world.server.addName(G, seat(3), 'Bo');
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    world.session = GUEST;
    const app = await holding(addSeat(1, seat(21), { name: 'Cleo' }));
    await refuse(app, 1, 'seat_cap');
    await showGroup(app);
    await says('Ask someone in it who has an account to add this one.');
    expect(rows().join()).not.toMatch(/\d/);
  });

  it('removes what was refused after a question that says what goes with it', async () => {
    const app = await holding(
      addSeat(1, seat(21), { name: 'Cleo' }),
      addBill(2, [seat(1), seat(21)]),
    );
    await refuse(app, 1, 'seat_cap');
    await showGroup(app);
    await button('Remove').click();
    await says('Remove \u{2068}Cleo\u{2069}?');
    expect(text()).toContain('1 other change waits for this one and goes too.');
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await vi.waitFor(() => expect(rows()).toEqual(['Ana You', 'Bruno']));
    expect(await app.store.outbox()).toEqual([]);
    expect(went).toEqual([]);
  });

  it('leads to the heading when a person is removed, or all are shown', async () => {
    for (let n = 10; n < 30; n += 1) world.server.addName(G, seat(n), `Person ${n}`);
    const app = await holding(addSeat(1, seat(5), { name: 'Zoe' }));
    await refuse(app, 1, 'seat_cap');
    await showGroup(app);
    const heading = (): Element | null => document.querySelector('main h1');
    await button('Remove').click();
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await vi.waitFor(() => expect(text()).not.toContain('Zoe'));
    await vi.waitFor(() => expect(document.activeElement).toBe(heading()));
    await button(/^Show all/).click();
    await vi.waitFor(() => expect(rows()).toHaveLength(22));
    await vi.waitFor(() => expect(document.activeElement).toBe(heading()));
  });

  it('sends again what can pass, and offers it for nothing else', async () => {
    const app = await holding(
      addSeat(1, seat(21), { name: 'Cleo' }),
      addSeat(2, seat(22), { name: 'Dario' }),
    );
    await refuse(app, 1, 'seat_cap');
    await refuse(app, 2, 'name_invalid');
    await showGroup(app);
    await vi.waitFor(() => expect(rows()).toHaveLength(4));
    await expect.element(button('Remove').nth(1)).toBeVisible();
    expect(button('Send again').elements()).toHaveLength(1);
    await button('Send again').click();
    await vi.waitFor(() => expect(rows()).toContain('Cleo Not sent yet'));
    await vi.waitFor(() => expect(document.activeElement?.matches('main h1')).toBe(true));
  });

  it('ends at the list when the group itself was refused and is removed', async () => {
    const app = await holding(createGroup(1, G2), addSeat(2, seat(21), { g: G2, name: 'Cleo' }));
    await refuse(app, 1, 'name_invalid');
    await showGroup(app, G2);
    await says('This name can\u{2019}t be used'.replace('\u{2019}', "'"));
    // It will never be sent, so nobody is told to wait for its link.
    expect(text()).not.toContain('Its link works once it has');
    await button('Remove').click();
    await says('1 other change waits');
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await vi.waitFor(() => expect(went).toEqual(['/']));
    expect(text()).not.toContain("isn't on this phone");
    expect(await app.store.outbox()).toEqual([]);
  });

  it('says so when one of what went may have been sent', async () => {
    const app = await holding(createGroup(1, G2), addSeat(2, seat(21), { g: G2, name: 'Cleo' }));
    await refuse(app, 1, 'name_invalid');
    const item = (await app.store.outbox()).find(({ id }) => id === uuid('op', 2));
    if (item === undefined) throw new Error('there is no such item');
    await app.store.commit({ outboxPut: [{ ...item, tries: 1 }] });
    await showGroup(app, G2);
    await button('Remove').click();
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await says('One may have been sent already. It will come back if it was.');
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector('dialog[open] h2')),
    );
    expect(went).toEqual([]);
    await button('OK').click();
    expect(went).toEqual(['/']);
  });

  it.each([
    ['a person', G, addSeat(1, seat(21), { name: 'Cleo' })],
    ['the group', G2, createGroup(1, G2)],
  ])('says so when there is nothing left to remove of %s', async (_, g, op) => {
    const app = await holding(op);
    await refuse(app, 1, 'seat_cap');
    await showGroup(app, g);
    await button('Remove').click();
    await rest();
    // Another tab sent it meanwhile, and this one has not read that yet.
    vi.spyOn(app, 'remove').mockResolvedValueOnce({ dropped: 0, mayHaveLanded: [], unsure: 0 });
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await says('Nothing was removed. It was sent already, or removed in another window.');
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(went).toEqual([]);
  });

  it('says so when something could not be removed or sent again', async () => {
    const app = await holding(addSeat(1, seat(21), { name: 'Cleo' }));
    await refuse(app, 1, 'seat_cap');
    await showGroup(app);
    vi.spyOn(app, 'sendAgain').mockRejectedValueOnce(new Error('no'));
    await button('Send again').click();
    await says("That didn't work. Try again.");
    await button('Remove').click();
    await vi.waitFor(() => expect(text()).not.toContain("didn't work"));
    await rest();
    vi.spyOn(app, 'remove').mockRejectedValueOnce(new Error('no'));
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Remove' }).click();
    await vi.waitFor(() => expect(sheet.element().textContent).toContain("That didn't work."));
    // The question is still there, to be answered once more.
    await sheet.getByRole('button', { name: 'Remove' }).click();
    await vi.waitFor(() => expect(rows()).toEqual(['Ana You', 'Bruno']));
  });

  it('says of a person too that they may have been sent already', async () => {
    const app = await holding(addSeat(1, seat(21), { name: 'Cleo' }));
    await refuse(app, 1, 'seat_cap');
    await showGroup(app);
    await button('Remove').click();
    await rest();
    const answer = { dropped: 1, mayHaveLanded: [uuid('op', 1)], unsure: 1 };
    vi.spyOn(app, 'remove').mockResolvedValueOnce(answer);
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await vi.waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
    await says('One may have been sent already. It will come back if it was.');
    await button('Dismiss').click();
    await vi.waitFor(() => expect(text()).not.toContain('sent already'));
  });

  it('cuts a long list short, but never what has a mark', async () => {
    for (let n = 10; n < 160; n += 1) world.server.addName(G, seat(n), `Person ${n}`);
    const app = await holding(addSeat(1, seat(5), { name: 'Zoe' }));
    const { container } = await showGroup(app);
    await vi.waitFor(() => expect(rows()).toHaveLength(13));
    expect(rows().at(-1)).toBe('Zoe Not sent yet');
    await button('Show all 153 people').click();
    await vi.waitFor(() => expect(rows()).toHaveLength(153));
    expectNoOverflow(container);
  });

  it('shows hostile names as text, within the width', async () => {
    const lines = HOSTILE_TEXT.flatMap(({ line }) => (line === null ? [] : [line.slice(0, 40)]));
    for (const [n, line] of lines.entries()) world.server.addName(G, seat(100 + n), line);
    const app = await world.started();
    const { container } = await showGroup(app);
    await button(/^Show all/).click();
    await vi.waitFor(() => expect(rows()).toHaveLength(lines.length + 2));
    expect(container.querySelectorAll('main li :is(script, img, b, a)')).toHaveLength(0);
    expect(document.documentElement.scrollWidth).toBe(innerWidth);
    expectNoOverflow(container);
  });

  it.each(['the row of the list', 'the row of the group'])(
    'says that it was deleted, by %s alone, until when it can come back and where',
    async (which) => {
      const app = await holding();
      const local = await app.store.group(G);
      if (local?.group == null) throw new Error('there is no such group');
      const { member, group } = local;
      const [deleted_at, purge_after] = [Date.UTC(2031, 0, 5, 8), Date.UTC(2031, 3, 5, 8)];
      const isListed = which === 'the row of the list';
      const next = isListed
        ? { ...local, member: { ...member, deleted_at, purge_after } }
        : { ...local, group: { ...group, del: 1 as const } };
      await app.store.commit({ groups: [next] });
      await showGroup(app);
      await says('This group was deleted.');
      if (isListed) await says('Anyone in it can bring it back until April 5, 2031.');
      await says('To bring it back, go to Settings.');
      expect(button('Add someone').elements()).toHaveLength(0);
      expect(page.getByRole('link', { name: 'Share the link' }).elements()).toHaveLength(0);
    },
  );

  it.each([
    ['its own screen', 'dormant', true],
    ['its settings', 'dormant_nolink', true],
    ['its settings', 'dormant', false],
  ] as const)('says who put it away when nobody used it: %s, %s', async (where, why, hasDay) => {
    const app = await holding();
    const local = await app.store.group(G);
    if (local?.group == null) throw new Error('there is no such group');
    const { member, group } = local;
    const at = { deleted_at: Date.UTC(2031, 0, 5, 8), purge_after: Date.UTC(2031, 3, 5, 8) };
    const next = {
      ...local,
      member: hasDay ? { ...member, ...at } : member,
      group: { ...group, del: 1 as const, why },
    };
    await app.store.commit({ groups: [next] });
    await (where === 'its settings' ? showSettings(app) : showGroup(app));
    await says('Pitchkin put this group away because nobody used it.');
    if (hasDay) await says('Anyone in it can bring it back until April 5, 2031.');
    expect(text()).not.toContain('deleted');
  });

  it('has no link to share before it was sent', async () => {
    const app = await holding(createGroup(1, G2));
    const share = page.getByRole('link', { name: 'Share the link' });
    const { unmount } = await showGroup(app, G2);
    await expect.element(share).toHaveAttribute('aria-disabled', 'true');
    expect(share.element().hasAttribute('href')).toBe(false);
    await says("This group hasn't been sent yet. Its link works once it has.");
    await unmount();
    await showGroup(app);
    await expect.element(share).toHaveAttribute('href', `/g/${G}/share`);
    expect(text()).not.toContain("hasn't been sent yet");
  });
});

describe('how Loading ends', () => {
  /** Takes from the phone all of the group but its place in the list. */
  async function unload(app: App): Promise<void> {
    const local = await app.store.group(G);
    if (local === null) throw new Error('there is no such group');
    await app.store.commit({ groups: [{ ...local, group: null, groupAt: null, loading: '' }] });
  }

  it('with the group, when the server answers', async () => {
    const app = await world.started();
    await unload(app);
    world.timers.clock.advance(60_000);
    await showGroup(app);
    await vi.waitFor(() => expect(rows()).toEqual(['Ana You', 'Bruno']));
  });

  it('without a network, with what is missing', async () => {
    const app = await holding();
    await unload(app);
    await showGroup(app);
    await says("The rest of this group comes when you're online.");
    expect(text()).not.toContain('Loading');
  });

  it('when the server fails, with that', async () => {
    const app = await world.started();
    await unload(app);
    world.timers.clock.advance(60_000);
    world.before = () => problem(500, 'internal');
    await showGroup(app);
    await says("This group couldn't be loaded yet. Pitchkin keeps trying.");
    expect(text()).not.toMatch(/Loading/);
  });

  it.each([true, false])('for a group that nobody knows, with a network %s', async (isOnline) => {
    const app = await world.started();
    await world.network(isOnline);
    world.timers.clock.advance(60_000);
    await showGroup(app, G2);
    await says("This group isn't on this phone.");
    await expect.element(button('Paste a link')).toBeVisible();
    expect(button('Remove from the list').elements()).toHaveLength(0);
  });

  it('with no number of people while some may be missing', async () => {
    const app = await holding();
    const local = await app.store.group(G);
    if (local === null) throw new Error('there is no such group');
    await app.store.commit({ groups: [{ ...local, loading: uuid('thing', 1) }] });
    await showGroup(app);
    await says("The rest of this group comes when you're online.");
    expect(rows()).toHaveLength(2);
    expect(text()).not.toContain('2 people');
  });

  it('when the round could not even begin', async () => {
    const app = await world.started();
    await unload(app);
    vi.spyOn(app, 'syncNow').mockRejectedValue(new Error('no'));
    await showGroup(app);
    await says("This group couldn't be loaded yet.");
  });

  it('and begins anew when a group that was whole is loaded once more', async () => {
    const app = await world.started();
    await unload(app);
    world.timers.clock.advance(60_000);
    world.before = () => problem(500, 'internal');
    await showGroup(app);
    await says("This group couldn't be loaded yet.");
    world.before = () => null;
    await world.pass(20_000);
    await says('2 people');
    await vi.waitFor(() => expect(text()).not.toContain("couldn't be loaded"));
    world.timers.clock.advance(60_000);
    const letGo = slow();
    await unload(app);
    await says('Loading');
    expect(text()).not.toContain("couldn't be loaded");
    letGo();
    await says('2 people');
  });

  it('for a group that nobody knows only once the server was asked', async () => {
    const app = await world.started();
    const { length } = world.syncs;
    await showGroup(app, G2);
    // The round before this ended a moment ago, so the next one has to wait.
    await says("This group couldn't be loaded yet. Pitchkin keeps trying.");
    expect(world.syncs).toHaveLength(length);
    expect(text()).not.toContain("isn't on this phone");
    await world.pass(5_000);
    await says("This group isn't on this phone.");
    expect(world.syncs).toHaveLength(length + 1);
  });

  it('with one question for one look at it, whatever the phone stores meanwhile', async () => {
    const app = await world.started();
    world.timers.clock.advance(60_000);
    const { length } = world.syncs;
    await showGroup(app, G2);
    await says("This group isn't on this phone.");
    // A second question would be answered once the gap after the first is over.
    await world.pass(5_000);
    expect(world.syncs).toHaveLength(length + 1);
  });

  it('with a round of its own when one was already going on', async () => {
    const app = await world.started();
    world.timers.clock.advance(60_000);
    const { length } = world.syncs;
    const letGo = slow();
    void app.syncNow('visible');
    await vi.waitFor(() => expect(world.syncs).toHaveLength(length + 1));
    await showGroup(app, G2);
    await says('Loading');
    world.before = () => null;
    letGo();
    // The round that was going on may have begun before the group was missed.
    await world.pass(5_000);
    await vi.waitFor(() => expect(world.syncs).toHaveLength(length + 2));
  });

  it('for a group that nobody knows not while the server fails', async () => {
    const app = await world.started();
    world.timers.clock.advance(60_000);
    world.before = () => problem(500, 'internal');
    await showGroup(app, G2);
    await says("This group couldn't be loaded yet.");
    await world.pass(5_000);
    expect(text()).not.toContain("isn't on this phone");
    world.before = () => null;
    await world.pass(20_000);
    await says("This group isn't on this phone.");
    // Without a network there is nobody to ask, and what is said stays.
    await world.network(false);
    await world.network(true);
    expect(text()).toContain("isn't on this phone");
  });

  it('in the settings too', async () => {
    const app = await world.started();
    await showSettings(app, G2);
    await says("This group couldn't be loaded yet.");
    await world.pass(5_000);
    await says("This group isn't on this phone.");
  });

  it('for somebody who is not signed in', async () => {
    world.session = null;
    const app = await world.started();
    expect(app.phase).toBe('signed_out');
    await showGroup(app);
    await says("This group isn't on this phone.");
  });
});

describe('a group that left the phone', () => {
  const WORDS: Record<GoneReason, string> = {
    signed_out: 'A member signed this phone out of \u{2068}Book club\u{2069}.',
    link_reset: "This group's link was changed. Ask someone in the group for the new one.",
    removed: 'Someone took you out of',
    claimed: 'Someone with an account took over the name you had in',
    purged: 'was deleted for good.',
    unknown: "This group isn't on this phone.",
  };
  /** A phone whose group has just left it. */
  async function left(why: GoneReason, ...ops: PhoneOp[]): Promise<App> {
    const app = await holding(...ops);
    world.server.leave(G, `a:${ANA.account}`, why);
    await world.network(true);
    world.timers.clock.advance(60_000);
    await app.syncNow('change');
    await world.quiet();
    return app;
  }

  describe.each(Object.entries(WORDS) as [GoneReason, string][])('%s', (why, words) => {
    it('says why, and goes from the list', async () => {
      const app = await left(why);
      const { container } = await showGroup(app);
      await says(words.replace(/[\u{2068}\u{2069}]/gu, ''));
      expect(container.querySelector('h1')?.textContent).toBe('Book club');
      expect(text()).not.toContain('never sent');
      await expectNoAxe(container);
      await button('Remove from the list').click();
      await vi.waitFor(() => expect(went).toEqual(['/']));
      expect((await app.settings.all()).goneGroups).toEqual([]);
    });

    it('counts what was kept, and asks before that goes', async () => {
      const app = await left(why, addBill(1), addBill(2));
      await showGroup(app);
      if (why === 'purged') {
        // A link would promise a way back that there is not.
        await says("2 changes you made there were never sent, and can't be now.");
        expect(text()).not.toMatch(/link/i);
      } else {
        await says('2 changes you made there were never sent.');
        const open = why === 'unknown' ? "Open the group's link again" : 'Open a new link';
        await expect.element(button(open)).toBeVisible();
      }
      await button('Remove from the list').click();
      await says('Remove 2 changes too?');
      expect(await app.store.outbox()).toHaveLength(2);
      await rest();
      await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
      await vi.waitFor(() => expect(went).toEqual(['/']));
      expect(await app.store.outbox()).toEqual([]);
      expect((await app.settings.all()).goneGroups).toEqual([]);
    });
  });

  it('says of a change that was sent without an answer that it may come back', async () => {
    const app = await holding(addBill(1), addBill(2));
    const [first] = await app.store.outbox();
    if (first === undefined) throw new Error('there is no such item');
    await app.store.commit({ outboxPut: [{ ...first, tries: 1 }] });
    world.server.leave(G, `a:${ANA.account}`, 'removed');
    await world.network(true);
    world.timers.clock.advance(60_000);
    await app.syncNow('change');
    await showGroup(app);
    await button('Remove from the list').click();
    await says('One may have been sent already. It will come back if it was.');
    expect(text()).not.toContain('Nobody else has them');
  });

  it('takes out only what is of the group', async () => {
    const app = await left('removed', addBill(1));
    await world.network(false);
    await app.create(createGroup(2, G2));
    await app.forgetGroup(G, [uuid('op', 1), uuid('op', 2)]);
    expect((await app.store.outbox()).map(({ id }) => id)).toEqual([uuid('op', 2)]);
  });

  it('says what the changes know when the list does not know why it left', async () => {
    const app = await left('removed', addBill(1));
    await app.settings.update(({ goneGroups }) => ({
      goneGroups: goneGroups.map((entry) => ({ ...entry, why: 'unknown' as const })),
    }));
    await showGroup(app);
    await says('Someone took you out of Book club.');
  });

  it('says so when it could not be taken from the list', async () => {
    const app = await left('removed', addBill(1));
    await showGroup(app);
    await button('Remove from the list').click();
    await rest();
    vi.spyOn(app, 'forgetGroup').mockRejectedValueOnce(new Error('no'));
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Remove' }).click();
    await vi.waitFor(() => expect(sheet.element().textContent).toContain("That didn't work."));
    expect(went).toEqual([]);
    await sheet.getByRole('button', { name: 'Remove' }).click();
    await vi.waitFor(() => expect(went).toEqual(['/']));
  });

  it('never says a name that is not for whoever is here now', async () => {
    const app = await left('signed_out');
    await app.settings.update(({ goneGroups }) => ({
      goneGroups: goneGroups.map((entry) => ({ ...entry, name: null })),
    }));
    await showGroup(app);
    await says('A member signed this phone out of a group you were in.');
  });

  it('that the phone knows nothing of may be a link that was cut off', async () => {
    await showGroup(await world.started(), G2);
    // One round more has to say so, and it waits its two seconds.
    await world.pass(3_000);
    await says('If a link brought you here, its last part is missing.');
    await expect.element(button('Paste a link')).toBeVisible();
  });

  it('takes nothing out when the group came back meanwhile', async () => {
    const app = await holding(addBill(1));
    await app.forgetGroup(G, [uuid('op', 1)]);
    expect(await app.store.outbox()).toHaveLength(1);
  });
});

describe('the sheet for a new person', () => {
  const field = (): ReturnType<typeof page.getByRole> =>
    page.getByRole('textbox', { name: 'Name' });
  async function openSheet(app: App): Promise<void> {
    await showGroup(app);
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(1));
    await button('Add someone').click();
    await rest();
  }

  it('adds one after the other, also without a network', async () => {
    const app = await holding();
    await openSheet(app);
    await field().fill('Cleo');
    await button('Add').click();
    await says('Added');
    await expect.element(field()).toHaveValue('');
    await field().fill('Dario');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() =>
      expect(rows()).toEqual(['Ana You', 'Bruno', 'Cleo Not sent yet', 'Dario Not sent yet']),
    );
  });

  it('makes one person of two taps', async () => {
    const app = await holding();
    await openSheet(app);
    await field().fill('Cleo');
    await button('Add').dblClick();
    await says('Added');
    // A second one would come a moment after the first.
    await world.quiet();
    expect(text()).not.toContain('Type a name.');
    expect(await app.store.outbox()).toHaveLength(1);
  });

  it('makes one person when the form is sent twice before the button is off', async () => {
    const app = await holding();
    await openSheet(app);
    await field().fill('Cleo');
    for (let n = 0; n < 2; n += 1) formOf(field()).requestSubmit();
    await says('Added');
    await world.quiet();
    expect(await app.store.outbox()).toHaveLength(1);
  });

  it('takes a second tap that comes after the add for one of two, and a later one at its word', async () => {
    const app = await holding();
    await openSheet(app);
    await field().fill('Cleo');
    const form = formOf(field());
    const tapAt = (timeStamp: number): void => {
      const event = new SubmitEvent('submit', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: timeStamp });
      form.dispatchEvent(event);
    };
    tapAt(1_000);
    await says('Added');
    await expect.element(field()).toHaveValue('');
    tapAt(1_300);
    await world.quiet();
    expect(text()).not.toContain('Type a name.');
    tapAt(2_000);
    await says('Type a name.');
    expect(await app.store.outbox()).toHaveLength(1);
  });

  it('warns of a name that looks like another, and lets it be', async () => {
    const app = await holding(addSeat(1, seat(21), { name: 'Sam' }));
    await openSheet(app);
    await field().fill('\u{405}\u{430}m');
    // Two taps in a row are one: they do not answer the question that the first one asked.
    await button('Add').dblClick();
    await says("There's already a Sam here. Add another?");
    expect(await app.store.outbox()).toHaveLength(1);
    await rest();
    await button('Add another').click();
    await vi.waitFor(async () => expect(await app.store.outbox()).toHaveLength(2));
    await vi.waitFor(() => expect(rows().filter((row) => row.includes('Added'))).toHaveLength(2));
  });

  it('warns of two alphabets in one word', async () => {
    await openSheet(await holding());
    await field().fill('N\u{3BF}ra');
    await button('Add').click();
    await says("This name mixes alphabets. Check that it isn't a lookalike.");
    await field().fill('Nora');
    await expect.element(button('Add')).toBeVisible();
    expect(text()).not.toContain('mixes');
  });

  it('refuses nothing and too much, by the field', async () => {
    const app = await holding();
    await openSheet(app);
    await button('Add').click();
    await says('Type a name.');
    await field().fill('a'.repeat(41));
    await button('Add').click();
    await says('Use 40 characters or fewer.');
    // This is too long by its bytes alone, so the sentence says more than a number.
    await field().fill('\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}'.repeat(27));
    await button('Add').click();
    await says('Use 40 characters or fewer. Some emoji count as several.');
    expect(await app.store.outbox()).toEqual([]);
  });

  it('keeps what was typed when the phone could not keep the person, and says so', async () => {
    const app = await holding();
    await openSheet(app);
    vi.spyOn(app, 'create').mockRejectedValueOnce(new Error('no'));
    await field().fill('Cleo');
    await button('Add').click();
    await says("This wasn't saved. Try again.");
    await expect.element(field()).toHaveValue('Cleo');
    expect(text()).not.toContain('Added');
    // A new version of the app waits for as long as this is not saved.
    expect(update.isHeld('typing')).toBe(true);
    await button('Add').click();
    await says('Added');
  });

  it('says so when the phone is full', async () => {
    const app = await holding();
    await openSheet(app);
    vi.spyOn(app, 'create').mockRejectedValueOnce(new Error('no'));
    vi.spyOn(app, 'full', 'get').mockReturnValue(true);
    await field().fill('Cleo');
    await button('Add').click();
    await says("This phone is out of space, so this wasn't saved.");
    await expect.element(field()).toHaveValue('Cleo');
  });

  it('is ready for the next name after a tap on the button', async () => {
    await openSheet(await holding());
    await field().fill('Cleo');
    await button('Add').click();
    await says('Added');
    await vi.waitFor(() => expect(document.activeElement).toBe(field().element()));
  });

  it('keeps what was typed when the sheet is closed, and when the group leaves', async () => {
    const app = await world.started();
    await openSheet(app);
    await field().fill('Cleo');
    expect(update.isHeld('typing')).toBe(true);
    await button('Close').click();
    await vi.waitFor(() => expect(update.isHeld('typing')).toBe(false));
    await button('Add someone').click();
    await expect.element(field()).toHaveValue('Cleo');
    world.server.leave(G, `a:${ANA.account}`, 'removed');
    world.timers.clock.advance(60_000);
    await app.syncNow('change');
    await vi.waitFor(async () => expect(await app.store.group(G)).toBeNull());
    await says('Nothing can be saved right now. What you typed stays here.');
    await expect.element(field()).toHaveValue('Cleo');
    await expect.element(button('Add')).toBeDisabled();
  });
});

describe('the screen for a new group', () => {
  const field = (): ReturnType<typeof page.getByRole> =>
    page.getByRole('textbox', { name: 'Name of the group' });
  const made = async (app: App): Promise<PhoneOp[]> =>
    (await app.store.outbox()).map(({ op }) => op);

  it('makes one group of two taps, also without a network, and goes to it', async () => {
    const app = await holding();
    const { container } = await render(NewGroup, { app, leave });
    await expectNoAxe(container);
    expect(smallTargets(container).filter((each) => !each.includes('radio'))).toEqual([]);
    await field().fill('Lakeside trip');
    // A finger is on the words, which lie over the box.
    await page.getByText('Trip', { exact: true }).click();
    await expect.element(page.getByRole('radio', { name: 'Trip' })).toBeChecked();
    await page.getByRole('combobox', { name: 'Currency' }).selectOptions('EUR');
    await button('Make the group').dblClick();
    await vi.waitFor(() => expect(went).toHaveLength(1), { timeout: 10_000 });
    // A second one would come a moment after the first.
    await world.quiet();
    const ops = await made(app);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      k: 'group.create',
      s: { name: 'Lakeside trip', t: 'trip', cur: 'EUR', simp: 0 },
      create: { seat: { name: 'Person 1' } },
    });
    expect(went).toEqual([`/g/${ops[0]?.g}`]);
    expect(update.isHeld('typing')).toBe(false);
  });

  it('makes one group when the form is sent twice, and again before the screen is left', async () => {
    const app = await holding();
    await render(NewGroup, { app, leave });
    await field().fill('Lakeside trip');
    const form = formOf(field());
    for (let n = 0; n < 2; n += 1) form.requestSubmit();
    await vi.waitFor(() => expect(went).not.toEqual([]), { timeout: 10_000 });
    form.requestSubmit();
    await world.quiet();
    const ops = await made(app);
    expect(ops).toHaveLength(1);
    expect(new Set(went)).toEqual(new Set([`/g/${ops[0]?.g}`]));
  });

  it('begins with the currency of the account', async () => {
    await render(NewGroup, { app: await holding(), leave });
    const list = page.getByRole('combobox', { name: 'Currency' });
    await expect.element(list).toHaveValue('USD');
    expect((list.element() as HTMLSelectElement).options[0]?.text).toBe('USD, US Dollar');
    expect((list.element() as HTMLSelectElement).options.length).toBeGreaterThan(100);
  });

  it('says what is wrong with a name, and keeps it', async () => {
    const app = await holding();
    await render(NewGroup, { app, leave });
    await button('Make the group').click();
    await says('Type a name.');
    await field().fill('a'.repeat(61));
    await button('Make the group').click();
    await says('Use 60 characters or fewer.');
    vi.spyOn(app, 'create').mockRejectedValueOnce(new Error('no'));
    await field().fill('Book club');
    await button('Make the group').click();
    await says("This wasn't saved. Try again.");
    await expect.element(field()).toHaveValue('Book club');
    expect(went).toEqual([]);
    expect(update.isHeld('typing')).toBe(true);
    await button('Make the group').click();
    await vi.waitFor(() => expect(went).toHaveLength(1));
  });

  it('says so when the phone is full', async () => {
    const app = await holding();
    await render(NewGroup, { app, leave });
    vi.spyOn(app, 'create').mockRejectedValueOnce(new Error('no'));
    vi.spyOn(app, 'full', 'get').mockReturnValue(true);
    await field().fill('Book club');
    await button('Make the group').click();
    await says("This phone is out of space, so this wasn't saved.");
  });

  it('waits for the name of the account, which the group needs', async () => {
    const app = await holding();
    vi.spyOn(app, 'profile', 'get').mockReturnValue(null);
    await render(NewGroup, { app, leave });
    await says('Pitchkin is still getting your name.');
    await expect.element(button('Make the group')).toBeDisabled();
  });

  it('is not for a guest', async () => {
    world.server.enter(G, `d:${GUEST.tag}`, seat(2));
    world.session = GUEST;
    const { container } = await render(NewGroup, { app: await world.started(), leave });
    await says('Only people with an account can start a group.');
    expect(container.querySelector('form')).toBeNull();
  });
});

describe('the settings of a group', () => {
  const field = (): ReturnType<typeof page.getByRole> =>
    page.getByRole('textbox', { name: 'Name of the group' });
  const nameThere = (): unknown => world.server.head(G, G)?.state['name'];
  /** Somebody else gives the group a name. */
  function rename(name: string): void {
    const state = { ...(world.server.head(G, G)?.state as object), name };
    world.server.write(G, {
      ...{ id: uuid('op', 80 + name.length), kind: 'group.set', entityKind: 'group', entityId: G },
      ...{ state, patch: { name } },
    });
  }
  async function openSettings(): Promise<App> {
    const app = await world.started();
    const { container } = await showSettings(app);
    await expect.element(field()).toHaveValue('Book club');
    await expectNoAxe(container);
    expectNoOverflow(container);
    return app;
  }

  it('save a new name, and only a new one', async () => {
    const app = await openSettings();
    const change = vi.spyOn(app, 'change');
    await button('Save').click();
    expect(change).not.toHaveBeenCalled();
    await field().fill('Film club');
    await button('Save').click();
    await says('Saved.');
    expect(nameThere()).toBe('Film club');
    // It stays on, or the focus would go with it.
    await expect.element(button('Save')).toBeEnabled();
    await expect.element(button('Save')).toHaveFocus();
    await button('Save').click();
    expect(change).toHaveBeenCalledOnce();
    await field().fill('Game club');
    await button('Save').click();
    await vi.waitFor(() => expect(nameThere()).toBe('Game club'));
  });

  it('keep what is typed while the name before it is being saved', async () => {
    await openSettings();
    await field().fill('Mountain trip');
    const letGo = slow();
    await button('Save').click();
    await field().fill('Mountain trip 2027');
    letGo();
    await vi.waitFor(() => expect(nameThere()).toBe('Mountain trip'));
    await expect.element(button('Save')).toBeEnabled();
    // The screen hears of the new state a moment later, and that must not go over the text either.
    await world.quiet();
    await expect.element(field()).toHaveValue('Mountain trip 2027');
    expect(text()).not.toContain('Saved.');
    // It is a change of what was just saved, so nobody else is said to have been there.
    await button('Save').click();
    await says('Saved.');
    expect(nameThere()).toBe('Mountain trip 2027');
  });

  it('say "Saved." only of the name that is saved', async () => {
    await openSettings();
    await field().fill('Film club');
    await button('Save').click();
    await says('Saved.');
    await field().fill('Film club 2');
    await expect.element(button('Save')).toBeEnabled();
    expect(text()).not.toContain('Saved.');
  });

  it('never go over a newer name without saying so', async () => {
    await openSettings();
    await field().fill('Film club');
    rename('Chess club');
    await button('Save').click();
    await says('Someone changed this just now. Check it and try again.');
    await says('The name is now Chess club.');
    expect(nameThere()).toBe('Chess club');
    await expect.element(field()).toHaveValue('Film club');
    await button('Save').click();
    await says('Saved.');
    expect(nameThere()).toBe('Film club');
  });

  it('still know of the newer name when it came while somebody typed', async () => {
    const app = await openSettings();
    await field().fill('Film club');
    rename('Chess club');
    world.timers.clock.advance(60_000);
    await app.syncNow('change');
    await vi.waitFor(async () =>
      expect((await app.store.group(G))?.group?.name).toBe('Chess club'),
    );
    await expect.element(field()).toHaveValue('Film club');
    await button('Save').click();
    await says('Someone changed this just now.');
    expect(nameThere()).toBe('Chess club');
  });

  it('take a newer name over while nothing is typed', async () => {
    const app = await openSettings();
    rename('Chess club');
    world.timers.clock.advance(60_000);
    await app.syncNow('change');
    await expect.element(field()).toHaveValue('Chess club');
  });

  it('send the same change again when nobody knows whether it arrived', async () => {
    await openSettings();
    await field().fill('Film club');
    let ids: string[] = [];
    world.before = (r) => {
      const { ops } = r.body as { ops: { id: string }[] };
      ids = [...ids, ...ops.map(({ id }) => id)];
      return ids.length === 1 ? { kind: 'offline' } : null;
    };
    await button('Save').click();
    await vi.waitFor(() => expect(text()).toMatch(/You need a connection|Nobody can say/));
    await expect.element(field()).toHaveValue('Film club');
    expect(text()).not.toContain('Saved.');
    world.timers.clock.advance(60_000);
    await button('Save').click();
    await says('Saved.');
    expect(new Set(ids).size).toBe(1);
  });

  /** Has the server take the next change while its answer gets lost. */
  function loseAnswer(): void {
    world.before = (r) => {
      world.before = () => null;
      world.server.handle(world.session, r, world.timers.clock.now());
      return { kind: 'offline' };
    };
  }
  /** Has the phone hear what is new. */
  async function hear(app: App): Promise<void> {
    world.timers.clock.advance(60_000);
    await app.syncNow('change');
    await world.quiet();
  }

  it('say nothing of a lost answer once the phone knows that the change arrived', async () => {
    const app = await openSettings();
    await field().fill('Film club');
    loseAnswer();
    await button('Save').click();
    await says('Nobody can say yet whether that worked. Try again in a moment.');
    // There is a network, so nobody is told that there is none.
    expect(text()).not.toContain('You need a connection');
    await hear(app);
    await vi.waitFor(() => expect(text()).not.toContain('Nobody can say'));
    await expect.element(field()).toHaveValue('Film club');
  });

  it('go on saying "Saved." when the screen hears of that state later, or of a new person', async () => {
    const app = await openSettings();
    const read = app.store.read.bind(app.store);
    let letGo = (): void => undefined;
    const over = new Promise<void>((done) => (letGo = done));
    // What the screen follows comes late, and what the change itself reads does not.
    vi.spyOn(app.store, 'read').mockImplementation(async (ask) => {
      const got = await read(ask);
      if (typeof got === 'object' && got !== null && 'goWith' in got) await over;
      return got;
    });
    await field().fill('Film club');
    await button('Save').click();
    await says('Saved.');
    letGo();
    await world.quiet();
    await rest();
    expect(text()).toContain('Saved.');
    world.server.addName(G, seat(30), 'Cleo');
    await hear(app);
    await vi.waitFor(async () => expect(await app.store.seats(G)).toHaveLength(3));
    await rest();
    expect(text()).toContain('Saved.');
  });

  it('take the question back once the phone knows that the group is deleted', async () => {
    const app = await openSettings();
    await button('Delete the group').click();
    await rest();
    loseAnswer();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Delete the group' }).click();
    await vi.waitFor(() => expect(sheet.element().textContent).toContain('Nobody can say'));
    await hear(app);
    await says('This group was deleted.');
    await vi.waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
    expect(text()).not.toContain('Nobody can say');
  });

  it.each([
    [{ ok: false, why: 'limit' } as const, 'That was a lot for one day. Try again tomorrow.'],
    [{ ok: false, why: 'refused', reason: 'forbidden' } as const, "This couldn't be changed."],
  ])('say what came of a change that the server did not take: %j', async (answer, words) => {
    const app = await openSettings();
    vi.spyOn(app, 'change').mockResolvedValueOnce(answer);
    await field().fill('Film club');
    await button('Save').click();
    await says(words);
    await expect.element(field()).toHaveValue('Film club');
  });

  it('delete with the same change again when nobody knows whether it arrived', async () => {
    await openSettings();
    const ids: string[] = [];
    world.before = (r) => {
      ids.push(...(r.body as { ops: { id: string }[] }).ops.map(({ id }) => id));
      return ids.length === 1 ? { kind: 'offline' } : null;
    };
    await button('Delete the group').click();
    await rest();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Delete the group' }).click();
    await vi.waitFor(() => expect(sheet.element().textContent).toContain('Nobody can say'));
    world.timers.clock.advance(60_000);
    await sheet.getByRole('button', { name: 'Delete the group' }).click();
    await says('This group was deleted.');
    expect(ids.length).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(1);
  });

  it('bring a group back that somebody else deleted while a name was typed', async () => {
    const app = await openSettings();
    await field().fill('Film club');
    world.server.write(G, {
      ...{ id: uuid('op', 70), kind: 'group.delete', entityKind: 'group', entityId: G },
      ...{ state: { ...(world.server.head(G, G)?.state as object), del: 1 } },
    });
    await hear(app);
    await button('Bring it back').click();
    await expect.element(field()).toHaveValue('Film club');
    expect(world.server.head(G, G)?.state['del']).toBeUndefined();
    expect(text()).not.toContain('Someone changed this');
  });

  it('say nothing when somebody else did the same a moment before', async () => {
    const app = await openSettings();
    const state = world.server.head(G, G)?.state as object;
    const write = (n: number, kind: 'group.delete' | 'group.restore', more: object): void =>
      void world.server.write(G, {
        ...{ id: uuid('op', n), kind, entityKind: 'group', entityId: G },
        ...{ state: { ...state, ...more } },
      });
    await button('Delete the group').click();
    write(70, 'group.delete', { del: 1 });
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the group' }).click();
    await says('This group was deleted.');
    await vi.waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
    expect(text()).not.toContain('Someone changed this');
    write(71, 'group.restore', {});
    await button('Bring it back').click();
    await expect.element(button('Delete the group')).toBeVisible();
    await world.quiet();
    expect(text()).not.toContain('Someone changed this');
    expect(app.phase).toBe('ready');
  });

  it('delete the group and bring it back', async () => {
    await openSettings();
    await button('Delete the group').click();
    await says('Delete \u{2068}Book club\u{2069}?');
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the group' }).click();
    await says('This group was deleted.');
    expect(world.server.head(G, G)?.state['del']).toBe(1);
    await button('Bring it back').click();
    await expect.element(field()).toHaveValue('Book club');
    expect(world.server.head(G, G)?.state['del']).toBeUndefined();
  });

  it('keep a name that was typed while the group is deleted and brought back', async () => {
    await openSettings();
    await field().fill('Film club');
    await button('Delete the group').click();
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the group' }).click();
    await says('This group was deleted.');
    await button('Bring it back').click();
    await expect.element(field()).toHaveValue('Film club');
    expect(nameThere()).toBe('Book club');
    await button('Save').click();
    await says('Saved.');
    expect(nameThere()).toBe('Film club');
  });

  it('lead to the heading when the button that was pressed is gone', async () => {
    await openSettings();
    const heading = document.querySelector('main h1');
    await button('Delete the group').click();
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the group' }).click();
    await expect.element(button('Bring it back')).toBeVisible();
    await vi.waitFor(() => expect(document.activeElement).toBe(heading));
    await button('Bring it back').click();
    await expect.element(button('Delete the group')).toBeVisible();
    await vi.waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('do not delete a group that changed since the question', async () => {
    await openSettings();
    await button('Delete the group').click();
    rename('Chess club');
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the group' }).click();
    await says('Someone changed this just now. Check it and try again.');
    // The question was about something that is no longer so.
    await vi.waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
    expect(world.server.head(G, G)?.state['del']).toBeUndefined();
    await expect.element(field()).toHaveValue('Chess club');
  });

  it('do not delete it either when the phone heard of that behind the question', async () => {
    const app = await openSettings();
    await button('Delete the group').click();
    rename('Chess club');
    world.timers.clock.advance(60_000);
    await app.syncNow('change');
    await expect.element(field()).toHaveValue('Chess club');
    await rest();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the group' }).click();
    await says('Someone changed this just now. Check it and try again.');
    expect(world.server.head(G, G)?.state['del']).toBeUndefined();
  });

  it('leave a long name from the server alone, and hold a new one to the rule', async () => {
    rename('a'.repeat(61));
    const app = await world.started();
    await showSettings(app);
    await expect.element(field()).toHaveValue('a'.repeat(61));
    expect(document.querySelector('[aria-invalid]')).toBeNull();
    await field().fill('a'.repeat(62));
    await button('Save').click();
    await says('Use 60 characters or fewer.');
    expect(nameThere()).toBe('a'.repeat(61));
  });

  it('are off without a network, and keep what was typed', async () => {
    const app = await openSettings();
    await field().fill('Film club');
    await world.network(false);
    await says('You need a connection for this.');
    await expect.element(button('Save')).toBeDisabled();
    await expect.element(button('Delete the group')).toBeDisabled();
    await expect.element(field()).toHaveValue('Film club');
    expect(app.online).toBe(false);
  });

  it('are off while the group loads, and for one that was never sent', async () => {
    const app = await holding(createGroup(1, G2));
    const { unmount } = await showSettings(app, G2);
    await says("This group hasn't been sent yet.");
    await expect.element(button('Delete the group')).toBeDisabled();
    await unmount();
    await world.network(true);
    world.before = () => problem(500, 'internal');
    const local = await app.store.group(G);
    if (local === null) throw new Error('there is no such group');
    await app.store.commit({ groups: [{ ...local, loading: uuid('thing', 1) }] });
    await showSettings(app);
    await says('This group is still loading. Try again in a moment.');
    await expect.element(button('Delete the group')).toBeDisabled();
  });

  it('say why a group that the server refused cannot be changed', async () => {
    const app = await holding(createGroup(1, G2));
    await refuse(app, 1, 'name_invalid');
    await showSettings(app, G2);
    await says("This name can't be used.");
    expect(text()).not.toContain('You can change it once it has');
    await expect.element(button('Delete the group')).toBeDisabled();
  });

  it('say what would happen, and only the question says it plainly', async () => {
    await openSettings();
    expect(text()).toContain('If you delete this group, everyone loses it.');
    expect(text()).not.toContain('Everyone loses this group.');
    await button('Delete the group').click();
    await says('Everyone loses this group. Anyone in it can bring it back for 90 days.');
  });

  it('keep what was typed when the session ends', async () => {
    const app = await openSettings();
    await field().fill('Film club');
    world.session = null;
    world.timers.clock.advance(60_000);
    await app.syncNow('change');
    await vi.waitFor(() => expect(app.phase).toBe('signed_out'));
    await expect.element(field()).toHaveValue('Film club');
    await expect.element(button('Save')).toBeDisabled();
  });
});
