import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { Activity } from '../../../src/lib/activity/activity.svelte';
import type { FeedLine } from '../../../src/lib/activity/feed';
import { readFeed } from '../../../src/lib/activity/pages';
import type { App } from '../../../src/lib/app/app.svelte';
import { openDb } from '../../../src/lib/db/schema';
import { opened } from '../../../src/lib/app/links';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import { formatWhen } from '../../../src/lib/i18n/intl';
import ActivityList from '../../../src/lib/ui/ActivityList.svelte';
import { createGroup, G, G2 } from '../../node/sync/helpers/make';
import { expectNoAxe } from '../ui/axe';
import { expectNoOverflow } from '../ui/look';
import { World } from './tab';

let world: World;
beforeEach(async () => {
  world = new World();
  await i18n.use('en');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  opened.clear();
  await world.end();
  vi.restoreAllMocks();
});

type FeedApp = Pick<App, 'store' | 'history' | 'tried' | 'time'>;
const rows = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('li')].map(({ innerText }) =>
    innerText.replace(/\s+/g, ' ').trim(),
  );
const more = page.getByRole('button', { name: 'Show more' });
/** An app whose older changes a test answers for. */
const answering = (app: App, history: App['history']): FeedApp => ({
  ...{ store: app.store, history, tried: true, time: app.time },
});
/** The newest line that the phone has. */
const newest = async (app: App): Promise<FeedLine> =>
  (await readFeed(app.store, 1, [])).lines[0] as FeedLine;
/** Takes the oldest change of a group off the phone, so that only the server has it. */
async function hasOlder(g = G): Promise<void> {
  const db = openDb({ name: world.name });
  await db.ops.delete([g, 1]);
  db.close();
}

describe('what happened', () => {
  it('shows a new change by itself, with who made it', async () => {
    const app = await world.started();
    const { container } = await render(ActivityList, { app });
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const before = rows().length;
    await app.create(createGroup(1, G2));
    await world.pass(5_000);
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(before));
    expectNoOverflow(container);
    await expectNoAxe(container);
  });

  it('says that nothing has happened only once the server has said which groups there are', async () => {
    const app = await world.started();
    const empty = (isListed: boolean): FeedApp['store'] =>
      ({
        read: () =>
          Promise.resolve({ lines: [], titles: new Map(), ask: [], hasMore: false, isListed }),
      }) as unknown as FeedApp['store'];
    const early: FeedApp = { ...answering(app, vi.fn()), store: empty(false), tried: false };
    const { rerender } = await render(ActivityList, { app: early });
    await expect.element(page.getByText('Loading')).toBeInTheDocument();
    // Long enough for the phone's own copy to be read, which is empty.
    await new Promise((done) => setTimeout(done, 200));
    expect(document.body.innerText).not.toContain('Nothing has happened yet');
    expect(document.body.innerText).not.toContain("couldn't be loaded");
    // The first round is over, and nobody could be asked.
    await rerender({ app: { ...early, tried: true } });
    await expect
      .element(page.getByRole('heading', { name: "Your groups couldn't be loaded yet." }))
      .toBeVisible();
    expect(document.body.innerText).not.toContain('Nothing has happened yet');
    await expectNoAxe(document.body);
    await rerender({ app: { ...early, store: empty(true) } });
    await expect
      .element(page.getByRole('heading', { name: 'Nothing has happened yet' }))
      .toBeVisible();
    await expectNoAxe(document.body);
  });

  it('says when, by the clock of now', async () => {
    const app = await world.started();
    const { rerender } = await render(ActivityList, { app: answering(app, vi.fn()) });
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
    const { at } = await newest(app);
    const first = (): string | null | undefined => document.querySelector('li small')?.textContent;
    const soon = formatWhen(at, app.time, i18n.region);
    await expect.poll(first).toBe(soon);
    const time = app.time + 3 * 60 * 60_000;
    const later = formatWhen(at, time, i18n.region);
    expect(later).not.toBe(soon);
    await rerender({ app: { ...answering(app, vi.fn()), time } });
    await expect.poll(first).toBe(later);
  });

  it('gives up a link that a notice left open, or no new version would come', async () => {
    const app = await world.started();
    opened.put({ kind: 'group', id: G, secret: 's' });
    await render(ActivityList, { app });
    await vi.waitFor(() => expect(opened.link).toBeNull());
  });
});

describe('Show more', () => {
  it('asks the server, and is busy until it has answered', async () => {
    const app = await world.started();
    await hasOlder();
    let answer: (reply: Awaited<ReturnType<App['history']>>) => void = () => undefined;
    const history = vi.fn(
      () => new Promise<Awaited<ReturnType<App['history']>>>((done) => (answer = done)),
    );
    await render(ActivityList, { app: answering(app, history) });
    await more.click();
    await expect.element(more).toHaveAttribute('aria-disabled', 'true');
    await vi.waitFor(() => expect(history.mock.calls).toEqual([[G]]));
    answer({ more: true });
    await expect.element(more).not.toHaveAttribute('aria-disabled');
    expect(document.body.innerText).not.toContain('You need a connection');
  });

  it('leaves the focus on the page when there is nothing more', async () => {
    const app = await world.started();
    await hasOlder();
    const history = vi.fn(() => Promise.resolve({ problem: 'not_found' as const }));
    await render(ActivityList, { app: answering(app, history) });
    await more.click();
    await expect.element(more).not.toBeInTheDocument();
    await expect.element(page.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  const OFFLINE = 'You need a connection for this.';
  const OTHER = "That didn't work. Try again later.";
  it.each([
    ['offline', OFFLINE],
    ['busy', OTHER],
    ['no_space', OTHER],
    ['daily_cap', OTHER],
  ])('says after %s what is true of it', async (why, words) => {
    const app = await world.started();
    await hasOlder();
    const answers: unknown[] = [{ problem: why }, { more: true }];
    const history = vi.fn(() => Promise.resolve(answers.shift()));
    await render(ActivityList, { app: answering(app, history as unknown as App['history']) });
    await more.click();
    await expect.element(page.getByText(words)).toBeVisible();
    expect(document.body.innerText).not.toContain(words === OTHER ? OFFLINE : OTHER);
    // It can be tried again.
    await more.click();
    await vi.waitFor(() => expect(history).toHaveBeenCalledTimes(2));
    await expect.element(page.getByText(words)).not.toBeInTheDocument();
  });

  it('keeps the button while the group is still loading, and says nothing', async () => {
    const app = await world.started();
    await hasOlder();
    const history = vi.fn(() => Promise.resolve({ problem: 'loading' as const }));
    await render(ActivityList, { app: answering(app, history) });
    await more.click();
    await vi.waitFor(() => expect(history).toHaveBeenCalledOnce());
    await expect.element(more).toBeVisible();
    expect(document.body.innerText).not.toContain('You need a connection');
  });

  it('leaves out a group that the server does not have any more', async () => {
    const app = await world.started();
    await hasOlder();
    const history = vi.fn(() => Promise.resolve({ problem: 'not_found' as const }));
    await render(ActivityList, { app: answering(app, history) });
    await more.click();
    await expect.element(more).not.toBeInTheDocument();
    expect(document.body.innerText).not.toContain('You need a connection');
  });

  it('asks once when it is told twice', async () => {
    const app = await world.started();
    await hasOlder();
    const history = vi.fn(() => Promise.resolve({ more: true }));
    const activity = new Activity({ store: app.store, history });
    await Promise.all([activity.more(), activity.more()]);
    expect(history).toHaveBeenCalledOnce();
  });

  it('asks for no other group after one without an answer', async () => {
    const app = await world.started();
    await app.create(createGroup(1, G2));
    await world.pass(5_000);
    await hasOlder(G);
    await hasOlder(G2);
    const history = vi.fn(() => Promise.resolve({ problem: 'offline' }));
    await render(ActivityList, { app: answering(app, history) });
    await more.click();
    await expect.element(page.getByText(OFFLINE)).toBeVisible();
    expect(history).toHaveBeenCalledOnce();
  });

  it('asks for one group after another', async () => {
    const app = await world.started();
    await app.create(createGroup(1, G2));
    await world.pass(5_000);
    await hasOlder(G);
    await hasOlder(G2);
    let atWork = 0;
    let most = 0;
    const history = vi.fn(async () => {
      atWork += 1;
      most = Math.max(most, atWork);
      await new Promise((done) => setTimeout(done, 20));
      atWork -= 1;
      return { more: false };
    });
    await render(ActivityList, { app: answering(app, history) });
    await more.click();
    await vi.waitFor(() => expect(history).toHaveBeenCalledTimes(2));
    await expect.element(more).not.toHaveAttribute('aria-disabled');
    expect(most).toBe(1);
  });
});
