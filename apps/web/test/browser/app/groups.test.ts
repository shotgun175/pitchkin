import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../../src/lib/app/app.svelte';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import GroupList from '../../../src/lib/ui/GroupList.svelte';
import { addBill, createGroup, G, G2, seat } from '../../node/sync/helpers/make';
import { expectNoAxe } from '../ui/axe';
import { expectNoOverflow } from '../ui/look';
import { GUEST, World } from './tab';

let world: World;
beforeEach(async () => {
  world = new World();
  await i18n.use('en');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  vi.restoreAllMocks();
});

const show = (app: App): ReturnType<typeof render<typeof GroupList>> =>
  render(GroupList, { app, leave: { open: () => undefined } });
/** The words of each row, from the top. */
const rows = (): string[] =>
  [...document.querySelectorAll('li')].map((each) => each.innerText.replace(/\s+/g, ' ').trim());
const text = (): string => document.body.textContent ?? '';

describe('the list of groups', () => {
  it('shows a group with its people, and leads to it', async () => {
    const { container } = await show(await world.started());
    await vi.waitFor(() => expect(rows()).toEqual(['B Book club 2 people']));
    expect(container.querySelector('li a')?.getAttribute('href')).toBe(`/g/${G}`);
    await expect.element(page.getByRole('link', { name: 'New group' })).toBeVisible();
    expectNoOverflow(container);
    await expectNoAxe(container);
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
    await expect.element(page.getByRole('button', { name: 'Paste a group link' })).toBeVisible();
    expect(text()).not.toContain('New group');
  });

  it('offers a guest who has a group no other one', async () => {
    world.session = GUEST;
    world.server.addName(G, seat(3), 'Bo');
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    await show(await world.started());
    await vi.waitFor(() => expect(rows()).toEqual(['B Book club 3 people']));
    expect(text()).not.toContain('New group');
  });

  it('does not say that there are none before the server has answered', async () => {
    world.server.groups.clear();
    const app = await world.started();
    vi.spyOn(app, 'answered', 'get').mockReturnValue(false);
    vi.spyOn(app, 'last', 'get').mockReturnValue(null);
    await show(app);
    await expect.element(page.getByText('Loading')).toBeVisible();
    await new Promise((done) => setTimeout(done, 200));
    expect(text()).not.toContain('No groups yet');
  });
});
