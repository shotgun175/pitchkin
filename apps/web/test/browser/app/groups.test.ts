import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../../src/lib/app/app.svelte';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import GroupList from '../../../src/lib/ui/GroupList.svelte';
import { SYNC_LOCK } from '../../../src/lib/sync';
import { addBill, createGroup, G, G2, seat } from '../../node/sync/helpers/make';
import { addShared, ANA } from '../../node/sync/helpers/phone';
import { closeFrames, openFrame } from '../frame';
import { expectNoAxe } from '../ui/axe';
import { expectNoOverflow } from '../ui/look';
import { asks, GUEST, MOM, problem, syncsGet, World } from './tab';

const SECOND = 1_000;
let world: World;
beforeEach(async () => {
  world = new World();
  await i18n.use('en');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  closeFrames();
  vi.restoreAllMocks();
});

const show = (app: App): ReturnType<typeof render<typeof GroupList>> =>
  render(GroupList, { app, leave: { open: () => undefined } });
/** The words of each row, from the top. */
const rows = (): string[] =>
  [...document.querySelectorAll('li')].map((each) => each.innerText.replace(/\s+/g, ' ').trim());
const text = (): string => document.body.textContent ?? '';

/** Holds every answer to a sync back, until the function that this gives is called. */
function holdSyncs(): () => void {
  let letGo: () => void = () => undefined;
  const over = new Promise<null>((done) => (letGo = () => done(null)));
  world.before = ({ path }) => (path === '/api/sync' ? over : null);
  return letGo;
}

describe('the list of groups', () => {
  it('shows a group with its people, and leads to it', async () => {
    const { container } = await show(await world.started());
    await vi.waitFor(() => expect(rows()).toEqual(['B Book club 2 people']));
    expect(container.querySelector('li a')?.getAttribute('href')).toBe(`/g/${G}`);
    await expect.element(page.getByRole('link', { name: 'New group' })).toBeVisible();
    expectNoOverflow(container);
    await expectNoAxe(container);
  });

  it('marks once when the groups are there, for the tests that measure how long that takes', async () => {
    const marks = (): number => performance.getEntriesByName('pk-groups').length;
    performance.clearMarks('pk-groups');
    const app = await world.started();
    await show(app);
    expect(marks()).toBe(0);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(marks()).toBe(1);
    await app.create(createGroup(1, G2));
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(marks()).toBe(1);
  });

  it('shows at once what is made without a network, and that it waits', async () => {
    const app = await world.started();
    await show(app);
    await world.network(false);
    world.timers.clock.advance(60_000);
    await app.create(createGroup(1, G2));
    await vi.waitFor(() =>
      expect(rows()).toEqual(['B Book club 1 person Not sent yet', 'B Book club 2 people']),
    );
    await app.create(addBill(2, [seat(1), seat(9)]));
    await vi.waitFor(() => expect(rows()[1]).toContain('Not sent yet'));
    await world.network(true);
    await world.pass(5_000);
    // The server knows no ninth name.
    await vi.waitFor(() =>
      expect(rows().filter((row) => row.includes('Needs a look'))).toHaveLength(1),
    );
    expect(rows().join()).not.toContain('Not sent yet');
  });

  it('shows a group that is loading by that word when it has no name yet', async () => {
    const app = await world.started();
    const local = await app.store.group(G);
    if (local === null) throw new Error('there is no such group');
    await app.store.commit({
      groups: [
        {
          ...local,
          group: null,
          groupAt: null,
          loading: '',
          member: { ...local.member, name: '' },
        },
      ],
    });
    await show(app);
    await vi.waitFor(() => expect(rows()).toEqual(['Loading']));
  });

  it('says of a deleted group what its own screen says', async () => {
    const app = await world.started();
    const local = await app.store.group(G);
    if (local?.group == null) throw new Error('there is no such group');
    await app.store.commit({ groups: [{ ...local, group: { ...local.group, del: 1 } }] });
    await show(app);
    await vi.waitFor(() => expect(rows()).toEqual(['B Book club Deleted']));
    const group = { ...local.group, del: 1, why: 'dormant' } as const;
    await app.store.commit({ groups: [{ ...local, group }] });
    await vi.waitFor(() => expect(rows()).toEqual(['B Book club Put away']));
  });

  it('ends with the groups that are not on the phone any more', async () => {
    const app = await world.started();
    await app.settings.set({
      goneGroups: [
        { id: G2, name: 'Lakeside trip', why: 'removed', at: 1 },
        { id: 'x', name: null, why: 'removed', at: 1 },
        // This one is back.
        { id: G, name: 'Book club', why: 'removed', at: 1 },
      ],
    });
    await show(app);
    await vi.waitFor(() =>
      expect(rows()).toEqual([
        'B Book club 2 people',
        'L Lakeside trip Not on this phone anymore',
        'A group you were in Not on this phone anymore',
      ]),
    );
    expect(document.querySelectorAll('li a')).toHaveLength(1);
  });

  it('is empty for an account that has none, and offers to make one', async () => {
    world.server.groups.clear();
    const { container } = await show(await world.started());
    await expect.element(page.getByRole('heading', { name: 'No groups yet' })).toBeVisible();
    await expect.element(page.getByRole('link', { name: 'New group' })).toBeVisible();
    await expectNoAxe(container);
  });

  it('tells a guest who has none how to come back, and never to make one', async () => {
    world.session = GUEST;
    world.server.groups.clear();
    await show(await world.started());
    await expect
      .element(page.getByRole('heading', { name: "Open a group's link to join it again." }))
      .toBeVisible();
    await expect.element(page.getByRole('button', { name: 'Paste a link' })).toBeVisible();
    expect(text()).not.toContain('New group');
  });

  it('has a way in for the link of another group', async () => {
    // A link that is tapped in a message opens the browser and not the app on the Home Screen.
    await show(await world.started());
    await expect.element(page.getByRole('button', { name: 'Paste a link' })).toBeVisible();
  });

  it('offers a guest who has a group no other one', async () => {
    world.session = GUEST;
    world.server.addName(G, seat(3), 'Bo');
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    await show(await world.started());
    await vi.waitFor(() => expect(rows()).toEqual(['B Book club 3 people']));
    expect(text()).not.toContain('New group');
    expect(text()).toContain('Paste a link');
  });

  describe('that is empty', () => {
    const NOT_YET = "Your groups couldn't be loaded yet.";
    const NONE = 'No groups yet';
    const failSyncs = (): void => {
      world.before = syncsGet(problem(500, 'internal'));
    };
    beforeEach(() => world.server.groups.clear());

    it.each([
      ['an account', ANA, NONE, 'New group'],
      ['a guest', GUEST, "Open a group's link to join it again.", 'Paste a link'],
    ])('says so without a network to %s that has heard it before', async (_, me, none, way) => {
      world.session = me;
      await world.stop(await world.started());
      world.isOnline = false;
      const app = await world.started();
      await show(app);
      await vi.waitFor(() => expect(text()).toContain(none));
      expect(text()).not.toContain('Loading');
      expect(text()).toContain(way);
      expect(app.canSave).toBe(true);
    });

    it.each([
      ['an account', ANA, 'New group'],
      ['a guest', GUEST, 'Paste a link'],
    ])('waits for the first answer after %s came, and offers what works', async (_, me, way) => {
      world.session = null;
      const app = await world.started();
      const letGo = holdSyncs();
      await app.enter(asks(world, me));
      await show(app);
      // The word alone also stands there for the moment in which the phone reads what it has.
      await vi.waitFor(() => expect(text()).toContain(way));
      expect(text()).toContain('Loading');
      expect(text()).not.toMatch(/No groups yet|join it again|couldn't be loaded/);
      letGo();
      await vi.waitFor(() => expect(text()).toMatch(/No groups yet|join it again/));
      expect(text()).not.toContain('Loading');
    });

    it('never says it to somebody whose groups come a moment later', async () => {
      addShared(world.server, G);
      world.session = null;
      const app = await world.started();
      const letGo = holdSyncs();
      await app.enter(asks(world, ANA));
      const said: string[] = [];
      const watch = new MutationObserver(() => said.push(text()));
      watch.observe(document.body, { childList: true, subtree: true, characterData: true });
      await show(app);
      await expect.element(page.getByText('Loading')).toBeVisible();
      letGo();
      await world.quiet();
      await vi.waitFor(() => expect(rows()).toEqual(['B Book club 2 people']));
      watch.disconnect();
      expect(said.filter((each) => each.includes(NONE) || each.includes(NOT_YET))).toEqual([]);
    });

    /** Lets Ana in while another tab waits for its turn to sync, which it then has until this is called. */
    async function enterBeside(app: App): Promise<() => void> {
      let letGo: () => void = () => undefined;
      const over = new Promise<void>((done) => (letGo = done));
      // The locks of a frame are those of the page, but "quiet" does not wait for them.
      const { locks } = (await openFrame()).navigator;
      await app.enter(() => {
        void locks.request(SYNC_LOCK, () => over);
        return asks(world, ANA)();
      });
      await world.quiet();
      expect(app.last?.status).toBe('busy');
      return letGo;
    }

    // Over a minute of the app's clock passes here, which alone takes WebKit on Windows more than 10 seconds.
    it('waits while another tab loads them, but not without an end', async () => {
      world.session = null;
      const app = await world.started();
      const letGo = await enterBeside(app);
      await show(app);
      await vi.waitFor(() => expect(text()).toContain('New group'));
      await world.pass(10 * SECOND);
      expect(text()).toContain('Loading');
      expect(text()).not.toContain(NOT_YET);
      // The browser may have put that tab to sleep.
      await world.pass(25 * SECOND);
      await vi.waitFor(() => expect(text()).toContain(NOT_YET));
      letGo();
      await world.pass(35 * SECOND);
      await vi.waitFor(() => expect(text()).toContain(NONE));
    }, 30_000);

    it.each([
      ['an older round', true],
      ['the very first round', false],
    ])('does not take the end of %s for the first one of who came since', async (_, isLater) => {
      world.session = null;
      const app = world.tab();
      if (isLater) {
        await app.start();
        await world.pass(61 * SECOND);
      }
      // It has let go of its lock, and reads the store once more, when the sign-in is over already.
      let letGo: () => void = () => undefined;
      const over = new Promise<void>((done) => (letGo = done));
      const inside = app as unknown as { settle: (...all: unknown[]) => Promise<void> };
      const settle = inside.settle.bind(app);
      const end = vi.spyOn(inside, 'settle').mockImplementationOnce(async (...all) => {
        await over;
        await settle(...all);
      });
      const old = isLater ? app.syncNow('visible') : app.start();
      await vi.waitFor(() => expect(end).toHaveBeenCalledOnce());
      const answerSyncs = holdSyncs();
      await app.enter(asks(world, ANA));
      await show(app);
      const said: string[] = [];
      const watch = new MutationObserver(() => said.push(text()));
      watch.observe(document.body, { childList: true, subtree: true, characterData: true });
      const { length } = world.syncs;
      letGo();
      await old;
      await vi.waitFor(() => expect(world.syncs).toHaveLength(length + 1));
      await vi.waitFor(() => expect(text()).toContain('New group'));
      expect(text()).toContain('Loading');
      answerSyncs();
      await vi.waitFor(() => expect(text()).toContain(NONE));
      watch.disconnect();
      expect(said.filter((each) => each.includes(NOT_YET))).toEqual([]);
    });

    it('finds out by itself when the other tab got nowhere', async () => {
      world.session = null;
      const app = await world.started();
      const letGo = await enterBeside(app);
      failSyncs();
      await show(app);
      letGo();
      await world.pass(5 * SECOND);
      await vi.waitFor(() => expect(text()).toContain(NOT_YET));
    });

    it('says that they could not be loaded when the first answer fails, until one comes', async () => {
      world.session = null;
      const app = await world.started();
      failSyncs();
      await app.enter(asks(world, ANA));
      await world.quiet();
      const { container } = await show(app);
      await expect.element(page.getByText(NOT_YET)).toBeVisible();
      await expect.element(page.getByText('Pitchkin keeps trying.')).toBeVisible();
      await expect.element(page.getByRole('link', { name: 'New group' })).toBeVisible();
      await world.pass(35 * SECOND);
      expect(text()).toContain(NOT_YET);
      expect(text()).not.toContain(NONE);
      await expectNoAxe(container);
      world.before = () => null;
      await world.pass(60 * SECOND);
      await vi.waitFor(() => expect(text()).toContain(NONE));
    });

    it('does not wait where no answer can come', async () => {
      world.session = null;
      const app = await world.started();
      failSyncs();
      await app.enter(asks(world, ANA));
      await world.quiet();
      await world.stop(app);
      world.isOnline = false;
      await show(await world.started());
      await expect.element(page.getByText(NOT_YET)).toBeVisible();
      expect(text()).not.toContain('Loading');
    });

    it('forgets what the server said when the same person comes back', async () => {
      const app = await world.started();
      world.session = null;
      await world.pass(31 * SECOND);
      expect(app.phase).toBe('signed_out');
      failSyncs();
      await app.enter(asks(world, ANA));
      await world.quiet();
      await show(app);
      await expect.element(page.getByText(NOT_YET)).toBeVisible();
    });
  });

  describe('with a group that left', () => {
    it.each([
      ['a guest', GUEST, `d:${GUEST.tag}`],
      ['an account', ANA, `a:${ANA.account}`],
    ])('says how much of %s was not sent, and leads to its link', async (_, me, key) => {
      addShared(world.server, G2);
      if (me.account === null)
        for (const g of [G, G2]) {
          world.server.addName(g, seat(3), 'Bo');
          world.server.enter(g, key, seat(3));
        }
      world.session = me;
      const app = await world.started();
      await world.network(false);
      await app.create(addBill(1, undefined, { g: G2 }));
      world.server.leave(G2, key, 'removed');
      await world.network(true);
      await world.pass(5 * SECOND);
      const { container } = await show(app);
      const row = (): HTMLAnchorElement | null => container.querySelector(`a[href="/g/${G2}"]`);
      await vi.waitFor(() =>
        expect(row()?.innerText.replace(/\s+/g, ' ')).toBe(
          "B Book club 1 change not sent. Open the group's link to send it. Needs a look",
        ),
      );
      expectNoOverflow(container);
      await expectNoAxe(container);
    });

    it('promises no way back when it was deleted for good', async () => {
      addShared(world.server, G2);
      const app = await world.started();
      await world.network(false);
      await app.create(addBill(1, undefined, { g: G2 }));
      world.server.leave(G2, `a:${ANA.account}`, 'purged');
      await world.network(true);
      await world.pass(5 * SECOND);
      const { container } = await show(app);
      await vi.waitFor(() =>
        expect(container.innerText.replace(/\s+/g, ' ')).toContain(
          '1 change was never sent. The group was deleted for good.',
        ),
      );
    });

    it('tells whoever comes next nothing of it', async () => {
      world.session = GUEST;
      world.server.addName(G, seat(3), 'Bo');
      world.server.enter(G, `d:${GUEST.tag}`, seat(3));
      const app = await world.started();
      await world.network(false);
      await app.create(addBill(1));
      await world.network(true);
      world.session = null;
      await world.pass(5 * SECOND);
      expect((await app.settings.all()).goneGroups).toMatchObject([{ id: G, name: null }]);
      const letGo = holdSyncs();
      await app.enter(asks(world, MOM));
      await show(app);
      // Not before the round that gives the change up, and not after it.
      await vi.waitFor(async () => expect((await app.settings.all()).goneOf).toEqual(MOM));
      expect(rows()).toEqual([]);
      letGo();
      await world.pass(60 * SECOND);
      expect((await app.settings.all()).goneGroups).toEqual([]);
      expect(rows()).toEqual([]);
    });
  });
});
