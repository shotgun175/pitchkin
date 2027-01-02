import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { PhoneOp, SyncReply } from '@pitchkin/engine';
import type { App } from '../../src/lib/app/app.svelte';
import { openDb } from '../../src/lib/db/schema';
import { i18n } from '../../src/lib/i18n/index.svelte';
import type { Reply } from '../../src/lib/sync';
import ShareGroup from '../../src/lib/ui/ShareGroup.svelte';
import { createGroup, G, G2, uuid } from '../node/sync/helpers/make';
import { ANA } from '../node/sync/helpers/phone';
import type { Request } from '../node/sync/helpers/phone';
import { later as laterIn, takesLinks } from './app/door';
import { asks, problem, World } from './app/tab';
import { expectNoAxe } from './ui/axe';
import { expectNoOverflow, resetPage, smallTargets, THEMES, useTheme } from './ui/look';

const OLD = 'L'.repeat(22);
const OTHER = 'M'.repeat(22);
const urlOf = (secret: string): string => `${__PK_CONFIG__.origin}/g/${G}#${secret}`;
const textOf = (secret: string): string => `Join Book club on Pitchkin: ${urlOf(secret)}`;

vi.setConfig({ testTimeout: 30_000 });

let world: World;
let copy: ReturnType<typeof vi.fn>;
const leave = { open: (): void => undefined, done: (): void => undefined };

beforeEach(async () => {
  world = new World();
  world.session = ANA;
  world.before = takesLinks(world);
  copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  await i18n.use('en');
  await page.viewport(390, 664);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  resetPage();
  await world.end();
  vi.restoreAllMocks();
});

const soon = (is: () => void): Promise<void> => vi.waitFor(is, { timeout: 10_000 });
const text = (): string =>
  document.body.innerText.replace(/[\u2068\u2069]/g, '').replace(/\s+/g, ' ');
/** The same, when the clock has to run for it. */
const saysLater = (words: string): Promise<void> =>
  laterIn(world, () => expect(text()).toContain(words));
const says = (words: string): Promise<void> => soon(() => expect(text()).toContain(words));
const sheet = (): HTMLElement | null => document.querySelector('dialog[open]');
const button = (name: string) => page.getByRole('button', { name, exact: true });
/** A button of the sheet, which may have the name of one behind it, pressed with the keyboard. */
async function answer(name: string): Promise<void> {
  await soon(() => expect(sheet()).not.toBeNull());
  const found = [...(sheet()?.querySelectorAll('button') ?? [])].find(
    (each) => each.textContent.trim() === name,
  );
  if (found === undefined) throw new Error(`there is no ${name}`);
  found.focus();
  await userEvent.keyboard('{Enter}');
}
const linkNow = (): string | null => world.server.need(G).link;
/** The changes of a link that were sent. */
const changes = (): PhoneOp[] =>
  world.syncs.flatMap(({ ops }) => ops.filter((op) => op.k === 'link.set'));

type Share = (data: { text: string }) => Promise<void>;
async function show(
  app: App,
  share: Share | undefined = undefined,
  g = G,
): Promise<ReturnType<typeof render<typeof ShareGroup>>> {
  const screen = await render(ShareGroup, { app, leave, g, ...(share && { share }) });
  await soon(() => expect(text()).not.toContain('Loading'));
  return screen;
}
/** Has the answers to a change of the link be lost, after the server has made it or before. */
function loses(isMade: boolean): () => void {
  const real = takesLinks(world);
  let isOver = false;
  world.before = (r: Request): Reply | null => {
    const isChange =
      r.path === '/api/sync' &&
      (r.body as { ops: PhoneOp[] }).ops.some((op) => op.k === 'link.set');
    if (!isChange || isOver) return isOver ? real(r) : null;
    if (isMade) real(r);
    return { kind: 'offline' };
  };
  return () => (isOver = true);
}

describe('giving the link away', () => {
  it('opens the sheet of the phone, or copies, and shows the link only for a tap', async () => {
    const share = vi.fn<Share>().mockResolvedValue();
    const { container } = await show(await world.started(), share);
    await says('Anyone with this link can join Book club and see everything in it.');
    expect(text()).toContain(
      'Copied links can show up on your other devices and in clipboard history.',
    );
    expect(document.documentElement.outerHTML).not.toContain(OLD);
    expect(copy).not.toHaveBeenCalled();
    await button('Share').click();
    expect(share.mock.calls).toEqual([[{ text: textOf(OLD) }]]);
    expect(copy).not.toHaveBeenCalled();
    await button('Copy').click();
    await says('Copied.');
    expect(copy.mock.calls).toEqual([[textOf(OLD)]]);
    expect(document.documentElement.outerHTML).not.toContain(OLD);
    await button('Show the link').click();
    expect(container.innerText).toContain(urlOf(OLD));
  });

  describe('by what the browser has', () => {
    const had = Object.getOwnPropertyDescriptor(navigator, 'share');
    const setShare = (value: unknown): void =>
      void Object.defineProperty(navigator, 'share', { value, configurable: true });
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'share');
      if (had !== undefined) Object.defineProperty(navigator, 'share', had);
    });
    const main = (container: HTMLElement): string[] =>
      [...container.querySelectorAll<HTMLElement>('main [data-kind="main"]')].map((each) =>
        each.innerText.trim(),
      );

    it('has Copy as its main way where there is no sheet', async () => {
      setShare(undefined);
      const { container } = await show(await world.started());
      expect(button('Share').query()).toBeNull();
      expect(main(container)).toEqual(['Copy']);
    });

    it('has Share as its main way, which a browser takes from itself only', async () => {
      const seen: unknown[] = [];
      setShare(function (this: unknown, data: unknown) {
        seen.push([this === navigator, data]);
        return Promise.resolve();
      });
      const { container } = await show(await world.started());
      expect(main(container)).toEqual(['Share']);
      await button('Share').click();
      expect(seen).toEqual([[true, { text: textOf(OLD) }]]);
    });
  });

  it('says nothing when the person closes the sheet of the phone, and else what helps', async () => {
    const share = vi.fn<Share>().mockRejectedValueOnce(new DOMException('no', 'AbortError'));
    await show(await world.started(), share);
    await button('Share').click();
    await new Promise((done) => setTimeout(done, 100));
    expect(text()).not.toContain("That didn't work");
    share.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    await button('Share').click();
    await says("That didn't work. Show the link below and copy it by hand.");
    copy.mockRejectedValueOnce(new Error('no'));
    await button('Copy').click();
    await says("That didn't work.");
  });

  it('gives the link of now, not the one that the phone knew', async () => {
    const app = await world.started();
    // Whoever comes right after a round has what it brought.
    await world.pass(3_000);
    const { length } = world.syncs;
    world.server.need(G).link = OTHER;
    await show(app);
    await soon(() => expect(world.syncs).toHaveLength(length + 1));
    await world.quiet();
    await button('Copy').click();
    expect(copy.mock.lastCall).toEqual([textOf(OTHER)]);
  });

  it('says without a network that the link may be old, and changes nothing', async () => {
    const app = await world.started();
    await world.network(false);
    await show(app);
    await says("You're offline. If someone has changed this link meanwhile");
    await expect.element(button('Copy')).toBeEnabled();
    await expect.element(button('Make a new link')).toBeDisabled();
    await expect.element(button('Turn off the link')).toBeDisabled();
  });

  it('gives none for a group that was not sent yet, nor for a deleted one', async () => {
    const app = await world.started();
    await world.network(false);
    await app.create(createGroup(1, G2));
    const { unmount } = await show(app, undefined, G2);
    await says("This group hasn't been sent yet. Its link works once it has.");
    expect(button('Copy').query()).toBeNull();
    await unmount();
    await world.network(true);
    const state = { name: 'Book club', t: 'trip', cur: 'USD', simp: 0, del: 1 };
    world.server.write(G, {
      ...{ id: uuid('op', 99), kind: 'group.delete', entityKind: 'group', entityId: G },
      state,
    });
    await show(app);
    await saysLater("This group was deleted, so its link doesn't work.");
    expect(button('Copy').query()).toBeNull();
  });
});

it('ends "Loading" when the server only fails', async () => {
  await world.stop(await world.started());
  const db = openDb({ name: world.name });
  await db.groups.delete(G);
  db.close();
  world.before = () => problem(500, 'internal');
  await render(ShareGroup, { app: await world.started(), leave, g: G });
  await saysLater("This group couldn't be loaded yet.");
  expect(text()).not.toContain('Loading');
});

it('sends no name that a chat would make a link of, before the real one', async () => {
  const state = { name: 'some-site.example/join', t: 'trip', cur: 'USD', simp: 0 };
  world.server.write(G, {
    ...{ id: uuid('op', 98), kind: 'group.set', entityKind: 'group', entityId: G },
    state,
  });
  const share = vi.fn<Share>().mockResolvedValue();
  await show(await world.started(), share);
  await says('Anyone with this link can join some-site.example/join');
  await button('Share').click();
  await button('Copy').click();
  const words = `Join our group on Pitchkin: ${urlOf(OLD)}`;
  expect(share.mock.calls).toEqual([[{ text: words }]]);
  expect(copy.mock.calls).toEqual([[words]]);
});

describe('a group that was put away because nobody used it', () => {
  /** Has the server put the group away, as its sweep does. */
  const putAway = (why: 'dormant' | 'dormant_nolink'): void => {
    const state = { name: 'Book club', t: 'trip', cur: 'USD', simp: 0, del: 1, why };
    world.server.write(G, {
      ...{ id: uuid('op', 99), kind: 'group.delete', entityKind: 'group', entityId: G },
      state,
    });
  };

  it('still gives its link, which brings it back, and can turn it off', async () => {
    putAway('dormant');
    await show(await world.started());
    await says('Anyone with this link can join Book club and see everything in it.');
    await button('Copy').click();
    expect(copy.mock.lastCall).toEqual([textOf(OLD)]);
    expect(text()).not.toContain('deleted');
    // The server would refuse a new one.
    expect(button('Make a new link').query()).toBeNull();
    await button('Turn off the link').click();
    // The server would refuse to turn it on again.
    const sheet = document.querySelector('dialog[open]')?.textContent ?? '';
    expect(sheet).toContain('first bring the group back in its Settings.');
    expect(sheet).not.toContain('turning it on makes a new one');
    await answer('Turn off the link');
    await says('This group was put away because nobody used it, and its link is off.');
    await says('To turn the link on again, first bring the group back in its Settings.');
    expect(linkNow()).toBeNull();
    await soon(() => expect(document.activeElement).toBe(document.querySelector('main h1')));
  });

  it('has none when it was off by then', async () => {
    world.server.need(G).link = null;
    putAway('dormant_nolink');
    await show(await world.started());
    await says('This group was put away because nobody used it, and its link is off.');
    await says('To turn the link on again, first bring the group back in its Settings.');
    expect(button('Copy').query()).toBeNull();
    expect(button('Turn it on with a new link').query()).toBeNull();
  });
});

describe('a new link', () => {
  it('is not made while nobody may save', async () => {
    const app = await world.started();
    await show(app);
    await expect.element(button('Make a new link')).toBeEnabled();
    let letGo = (): void => undefined;
    const waits = new Promise<void>((done) => (letGo = done));
    const entered = app.enter(async () => {
      await waits;
      return asks(world, ANA)();
    });
    await expect.element(button('Make a new link')).toBeDisabled();
    await expect.element(button('Turn off the link')).toBeDisabled();
    letGo();
    await entered;
  });

  it('takes the place of the old one after a question that says who loses what', async () => {
    const app = await world.started();
    await show(app);
    await button('Make a new link').click();
    await soon(() => expect(sheet()).not.toBeNull());
    expect(sheet()?.innerText).toContain('the old one stops working at once.');
    expect(sheet()?.innerText).toContain('also someone who came in by the old link');
    expect(linkNow()).toBe(OLD);
    await answer('Make a new link');
    await says("There's a new link, and the old one doesn't work anymore.");
    expect(sheet()).toBeNull();
    expect(linkNow()).toMatch(/^[\w-]{22}$/);
    expect(linkNow()).not.toBe(OLD);
    expect(changes()).toMatchObject([{ g: G, link: { from: OLD, to: linkNow() } }]);
    await button('Copy').click();
    expect(copy.mock.calls).toEqual([[textOf(linkNow() ?? '')]]);
  });

  it('is the one that is given away from the moment the server has it', async () => {
    const real = takesLinks(world);
    // The list that comes with the answer, and every later one, is from before the change.
    world.before = (r) => {
      const reply = real(r) ?? world.server.handle(world.session, r, world.timers.clock.now());
      if (r.path !== '/api/sync' || reply.kind !== 'ok') return reply;
      const body = reply.body as SyncReply;
      const groups = body.groups.map((group) => ({ ...group, link_secret: OLD }));
      return { kind: 'ok', body: { ...body, groups } };
    };
    await show(await world.started());
    await button('Make a new link').click();
    await answer('Make a new link');
    await says("There's a new link");
    await button('Copy').click();
    expect(linkNow()).not.toBe(OLD);
    expect(copy.mock.lastCall).toEqual([textOf(linkNow() ?? '')]);
  });

  it('is not made when the person keeps the old one', async () => {
    await show(await world.started());
    await button('Make a new link').click();
    await answer('Keep the old one');
    await soon(() => expect(sheet()).toBeNull());
    expect(changes()).toEqual([]);
  });

  it('is made once, however often they tap', async () => {
    await show(await world.started());
    await button('Make a new link').click();
    await soon(() => expect(sheet()).not.toBeNull());
    // Both at once, before the button could be off.
    const go = [...(sheet()?.querySelectorAll('button') ?? [])].find(
      (each) => each.textContent.trim() === 'Make a new link',
    );
    await new Promise((done) => setTimeout(done, 600));
    go?.click();
    go?.click();
    await says("There's a new link");
    expect(changes()).toHaveLength(1);
  });

  it('is not made over one that somebody else just made', async () => {
    const app = await world.started();
    await show(app);
    await world.quiet();
    await button('Make a new link').click();
    await soon(() => expect(sheet()).not.toBeNull());
    world.server.need(G).link = OTHER;
    await answer('Make a new link');
    await says('Someone else changed the link just now. This is how it is now.');
    expect(linkNow()).toBe(OTHER);
    await world.quiet();
    await button('Copy').click();
    expect(copy.mock.lastCall).toEqual([textOf(OTHER)]);
  });

  it('whose answer was lost is found by the next round', async () => {
    const app = await world.started();
    await show(app);
    await world.quiet();
    loses(true);
    await button('Make a new link').click();
    await answer('Make a new link');
    await says('Nobody can say yet whether that worked.');
    // The first round that may go, and not the next one by the clock.
    await world.pass(12_000);
    await says("There's a new link");
    await button('Copy').click();
    expect(copy.mock.lastCall).toEqual([textOf(linkNow() ?? '')]);
    expect(changes()).toHaveLength(1);
  });

  it('that never reached the server leaves the old one as it is', async () => {
    const app = await world.started();
    await show(app);
    await world.quiet();
    loses(false);
    await button('Make a new link').click();
    await answer('Make a new link');
    await saysLater("This didn't work. Try again in a moment.");
    expect(linkNow()).toBe(OLD);
    await button('Copy').click();
    expect(copy.mock.lastCall).toEqual([textOf(OLD)]);
  });

  it('is given to nobody while it is open which one holds, and goes out again as the same', async () => {
    const app = await world.started();
    await show(app);
    await world.quiet();
    const real = takesLinks(world);
    world.before = () => ({ kind: 'offline' });
    await button('Make a new link').click();
    await answer('Make a new link');
    await says('Nobody can say yet whether that worked.');
    expect(button('Copy').query()).toBeNull();
    expect(button('Show the link').query()).toBeNull();
    // A round that failed too says nothing of it.
    const { length } = world.syncs;
    await world.pass(60_000);
    expect(world.syncs.length).toBeGreaterThan(length);
    expect(text()).toContain('Nobody can say yet whether that worked.');
    expect(button('Copy').query()).toBeNull();
    world.before = real;
    await button('Try again').click();
    await says("There's a new link");
    const [first, second] = changes();
    expect(second).toEqual(first);
  });

  it('that the group has no room for today says so', async () => {
    const app = await world.started();
    await show(app);
    await world.quiet();
    world.before = (r) => {
      const { ops } = r.body as { ops: PhoneOp[] };
      if (r.path !== '/api/sync' || ops.length === 0) return null;
      const rest = { ...r, body: { ...(r.body as object), ops: [] } };
      const reply = world.server.handle(world.session, rest, world.timers.clock.now());
      if (reply.kind !== 'ok') return reply;
      const results = ops.map(({ id }) => ({
        ...{ id, status: 429, code: 'group_daily_cap', retry_after: 60 },
      }));
      return { kind: 'ok', body: { ...(reply.body as object), results } };
    };
    await button('Make a new link').click();
    await answer('Make a new link');
    await says('That was a lot for one day. Try again tomorrow.');
    expect(sheet()).toBeNull();
    await button('Copy').click();
    expect(copy.mock.lastCall).toEqual([textOf(OLD)]);
  });
});

describe('a link that is off', () => {
  it('is turned off after a question, and on again as another one', async () => {
    const { container } = await show(await world.started());
    await button('Turn off the link').click();
    await soon(() => expect(sheet()).not.toBeNull());
    expect(sheet()?.innerText).toContain('Nobody new can join until you turn it on again.');
    expect(sheet()?.innerText).toContain('turning it on makes a new one');
    expect(sheet()?.innerText).toContain(
      'Without an account nobody can come back on another phone while it is off.',
    );
    await answer('Turn off the link');
    await says('The link is off. Nobody new can join.');
    expect(linkNow()).toBeNull();
    expect(changes()).toMatchObject([{ link: { from: OLD, to: null } }]);
    // The button that was pressed is gone, and another one stands in its place.
    const on = button('Turn it on with a new link');
    await soon(() => expect(document.activeElement).toBe(on.element()));
    expect(button('Copy').query()).toBeNull();
    expect(button('Show the link').query()).toBeNull();
    await expectNoAxe(container);

    await on.click();
    await says('The link is on again.');
    await soon(() => expect(document.activeElement).toBe(document.querySelector('main h1')));
    expect(linkNow()).toMatch(/^[\w-]{22}$/);
    expect(linkNow()).not.toBe(OLD);
    await button('Copy').click();
    expect(copy.mock.lastCall).toEqual([textOf(linkNow() ?? '')]);
  });

  it('that somebody else turned off is not given away any more', async () => {
    const app = await world.started();
    await show(app);
    await button('Turn off the link').click();
    await answer('Turn off the link');
    await button('Turn it on with a new link').click();
    await says('The link is on again.');
    await world.quiet();
    world.server.need(G).link = null;
    await app.syncNow('visible');
    await saysLater('The link is off.');
    expect(button('Copy').query()).toBeNull();
  });
});

describe.each(THEMES)('the look, %s', (theme) => {
  it.each([
    [390, '100%'],
    [320, '100%'],
    [390, '200%'],
  ])('is fine at %i px and %s', async (width, size) => {
    useTheme(theme);
    await page.viewport(width, 664);
    document.documentElement.style.fontSize = size;
    const { container } = await show(await world.started(), () => Promise.resolve());
    expectNoOverflow(container);
    expect(smallTargets(container)).toEqual([]);
    await expectNoAxe(container);
    await button('Turn off the link').click();
    await soon(() => expect(sheet()).not.toBeNull());
    expectNoOverflow(document.body);
    await expectNoAxe(document.body);
  });
});
