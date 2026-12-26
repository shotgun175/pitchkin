import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { opened, watchLinks } from '../../../src/lib/app/links';
import { shareLock } from '../../../src/lib/app/lock';
import { reloadPage } from '../../../src/lib/app/page';
import { HOLD_LOCK, Updates, type UpdatePorts } from '../../../src/lib/app/update.svelte';
import { FakeTimers } from '../../node/app/fake-timers';
import { addBill, uuid } from '../../node/sync/helpers/make';
import { FakeApp } from '../fixtures/fake-app.svelte';
import { FakeWorkers } from './fake-workers';
import { World } from './tab';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

let timers: FakeTimers;
let app: FakeApp;
let isVisible: boolean;
let memory: Map<string, string>;
const open: Updates[] = [];
const letGo: (() => void)[] = [];

beforeEach(() => {
  timers = new FakeTimers();
  app = new FakeApp();
  isVisible = true;
  memory = new Map();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  for (const page of open.splice(0)) page.stop();
  for (const free of letGo.splice(0)) free();
  await calm();
  await timers.pass(SECOND, calm);
  vi.restoreAllMocks();
});

/** Waits until the browser has done what it was asked. */
const calm = async (): Promise<void> => {
  for (let n = 0; n < 4; n += 1) await new Promise((done) => setTimeout(done, 5));
};

/** A page that a worker serves, or that the network gave. */
type Page = { update: Updates; workers: FakeWorkers; reload: ReturnType<typeof vi.fn> };
async function page(more: Partial<UpdatePorts> = {}, workers = new FakeWorkers()): Promise<Page> {
  const reload = vi.fn();
  const update = new Updates({
    clock: timers.clock,
    after: timers.after,
    isVisible: () => isVisible,
    reload,
    workers: workers.container,
    memory: {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => void memory.set(key, value),
    },
    build: 'a',
    newest: () => Promise.resolve('a'),
    next: () => Promise.resolve('a'),
    ...more,
  });
  open.push(update);
  update.start(app);
  await calm();
  return { update, workers, reload };
}
const hold = (
  update: Updates,
  ...[why = 'typing']: Parameters<Updates['hold']> | []
): (() => void) => {
  const free = update.hold(why);
  letGo.push(free);
  return free;
};
/** Lets time pass, and what comes of it. */
const pass = (ms: number): Promise<void> => timers.pass(ms, calm);
/** The page is out of sight for a while. */
async function away(ms: number): Promise<void> {
  isVisible = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(ms);
  isVisible = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await calm();
}
/** The server takes nothing from this version any more, and the app says so at every round. */
async function refuse({ update }: Page): Promise<void> {
  app.last = { status: 'refresh' };
  void update.forceUpdate();
  await calm();
}
/** Only another tab lets go of the lock when this page would load again. */
const once = (reload: Page['reload']): void => expect(reload).toHaveBeenCalledTimes(1);
const never = (reload: Page['reload']): void => expect(reload).not.toHaveBeenCalled();

describe('a new version', () => {
  it('comes by itself when the app was just opened', async () => {
    const workers = new FakeWorkers();
    const next = workers.arrive();
    const { reload } = await page({}, workers);
    expect(next.heard).toEqual([{ t: 'skip' }]);
    once(reload);
  });

  it('comes by itself when it arrives in the first three seconds, and not later', async () => {
    const early = await page();
    await pass(2 * SECOND);
    early.workers.arrive();
    await calm();
    once(early.reload);
    memory.clear();
    const late = await page();
    await pass(3 * SECOND);
    late.workers.arrive();
    await calm();
    never(late.reload);
    expect(late.update.state).toBe('ready');
  });

  it.each(['pointerdown', 'keydown', 'wheel', 'input'])(
    'does not come by itself any more after the first %s',
    async (what) => {
      const { workers, reload, update } = await page();
      document.body.dispatchEvent(new Event(what, { bubbles: true }));
      workers.arrive();
      await calm();
      never(reload);
      expect(update.state).toBe('ready');
    },
  );

  it('waits for the app to say what it holds', async () => {
    app.phase = 'booting';
    const workers = new FakeWorkers();
    workers.arrive();
    const { reload } = await page({}, workers);
    never(reload);
    app.phase = 'ready';
    await calm();
    once(reload);
  });

  it('comes by itself when the page is seen again after a minute, and not after less', async () => {
    const { workers, reload } = await page();
    await pass(10 * SECOND);
    workers.arrive();
    await away(59 * SECOND);
    never(reload);
    await away(60 * SECOND);
    once(reload);
  });

  it('has one try at each chance, and waits for the next one when another tab holds it up', async () => {
    const free = hold((await page()).update);
    const workers = new FakeWorkers();
    workers.arrive();
    const { reload } = await page({}, workers);
    never(reload);
    free();
    await pass(SECOND);
    app.phase = 'signed_out';
    await calm();
    never(reload);
    await away(MINUTE);
    once(reload);
  });

  it('counts the time out of sight from its start, and each time anew', async () => {
    isVisible = false;
    const { workers, reload } = await page();
    await pass(30 * SECOND);
    workers.arrive();
    isVisible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await away(31 * SECOND);
    never(reload);
  });

  it.each<[FakeApp['phase'], boolean]>([
    ['ready', true],
    ['signed_out', true],
    ['broken', true],
    ['ending', false],
    ['ended', false],
  ])('in an app that is %s comes by itself: %s', async (phase, comes) => {
    app.phase = phase;
    const { workers, reload } = await page();
    await pass(10 * SECOND);
    workers.arrive();
    await away(MINUTE);
    expect(reload).toHaveBeenCalledTimes(comes ? 1 : 0);
  });

  it('comes to an app that hangs in its start', async () => {
    app.phase = 'booting';
    const { workers, reload } = await page();
    workers.arrive();
    await calm();
    never(reload);
    await away(MINUTE);
    once(reload);
  });

  it('does not come by itself while changes wait, and comes when they are sent in time', async () => {
    app.unsent.waiting = 1;
    const { workers, reload, update } = await page();
    workers.arrive();
    await away(MINUTE);
    never(reload);
    expect(update.state).toBe('ready');
    app.unsent.waiting = 0;
    await calm();
    once(reload);
  });

  it('loads the page again once, however many ask for it', async () => {
    const { reload, update } = await page();
    update.reload();
    update.reload();
    once(reload);
  });

  it('comes at a tap, once, and only when the changes are sent', async () => {
    app.unsent.waiting = 2;
    const { workers, reload, update } = await page();
    await update.apply();
    await pass(5 * SECOND);
    const next = workers.arrive();
    await calm();
    never(reload);
    expect(update.asked).toBe(false);
    await update.apply();
    expect(update.asked).toBe(true);
    await update.apply();
    await pass(MINUTE);
    expect(next.heard).toEqual([]);
    app.unsent.waiting = 0;
    await calm();
    expect(next.heard).toEqual([{ t: 'skip' }]);
    once(reload);
  });

  it('that takes over in another tab loads this one again too, once', async () => {
    app.unsent.waiting = 1;
    const { workers, reload } = await page();
    await pass(5 * SECOND);
    workers.arrive();
    workers.takeOver();
    await calm();
    workers.arrive();
    workers.takeOver();
    await calm();
    once(reload);
  });

  it('reaches a page that no worker serves, which the browser tells nothing', async () => {
    const workers = new FakeWorkers(false);
    const { reload, update } = await page({}, workers);
    await pass(5 * SECOND);
    workers.arrive();
    await calm();
    never(reload);
    expect(update.state).toBe('ready');
    await update.apply();
    once(reload);
  });

  it('says that something in the page would be lost now', async () => {
    const { update } = await page();
    expect(update.isBusy).toBe(false);
    const letGo = update.hold('codes');
    expect(update.isBusy).toBe(true);
    letGo();
    expect(update.isBusy).toBe(false);
  });

  it('is asked for again when it did not take over in ten seconds', async () => {
    const { workers, reload, update } = await page();
    await pass(5 * SECOND);
    const next = workers.arrive();
    const { answer } = next;
    next.answer = () => undefined;
    void update.apply();
    await pass(9 * SECOND);
    void update.apply();
    await pass(2 * SECOND);
    expect(next.heard).toHaveLength(1);
    expect(update.state).toBe('ready');
    next.answer = answer;
    await update.apply();
    once(reload);
  });

  it('does not come by itself twice in a minute, as while two versions are at the server', async () => {
    const first = await page();
    first.workers.arrive();
    await calm();
    once(first.reload);
    const second = await page();
    second.workers.arrive();
    await calm();
    never(second.reload);
    await second.update.apply();
    once(second.reload);
  });

  it('does not come by itself where the tab cannot remember that it did', async () => {
    const refuses = (): never => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    const { workers, reload, update } = await page({
      memory: { getItem: refuses, setItem: refuses },
    });
    workers.arrive();
    await calm();
    never(reload);
    await update.apply();
    once(reload);
  });

  it('is nothing in a browser without workers, or when the worker is taken off the phone', async () => {
    const none = await page({ workers: undefined });
    await none.update.apply();
    expect(none.update.state).toBe('none');
    never(none.reload);
    const { workers, reload } = await page();
    workers.controller = null;
    workers.dispatchEvent(new Event('controllerchange'));
    await calm();
    never(reload);
  });

  it('is looked for when the page is seen, once an hour at most', async () => {
    const { workers } = await page();
    await away(30 * MINUTE);
    expect(workers.looks).toBe(0);
    await away(30 * MINUTE);
    await away(59 * MINUTE);
    expect(workers.looks).toBe(1);
    workers.find = () => Promise.reject(new TypeError('no network'));
    await away(MINUTE);
    expect(workers.looks).toBe(2);
    timers.clock.advance(-10 * MINUTE);
    await away(0);
    expect(workers.looks).toBe(3);
  });
});

describe('a page that stays in sight', () => {
  it('looks for a new version once an hour too', async () => {
    const { workers } = await page();
    await pass(59 * MINUTE);
    expect(workers.looks).toBe(0);
    await pass(MINUTE);
    expect(workers.looks).toBe(1);
    await pass(60 * MINUTE);
    expect(workers.looks).toBe(2);
  });

  it('counts the hour from the last look, and leaves it to be seen again when it is not', async () => {
    const { workers } = await page();
    await pass(30 * MINUTE);
    await away(40 * MINUTE);
    expect(workers.looks).toBe(1);
    await pass(59 * MINUTE);
    expect(workers.looks).toBe(1);
    await pass(MINUTE);
    expect(workers.looks).toBe(2);
    isVisible = false;
    await pass(120 * MINUTE);
    expect(workers.looks).toBe(2);
  });

  it('goes on doing so when the clock is set back, and ends it with the page', async () => {
    let back = 0;
    const clock = { ...timers.clock, now: () => timers.clock.now() - back };
    const { workers, update } = await page({ clock });
    await pass(30 * MINUTE);
    back = 24 * 60 * MINUTE;
    await pass(30 * MINUTE);
    expect(workers.looks).toBe(1);
    await pass(60 * MINUTE);
    expect(workers.looks).toBe(2);
    update.stop();
    await pass(120 * MINUTE);
    expect(workers.looks).toBe(2);
  });
});

// It began while its worker was being replaced, so it takes the new one for its own.
describe('a page that is older than its worker', () => {
  const next = (): Promise<string> => Promise.resolve('b');

  it('is loaded again as soon as it has begun', async () => {
    const { reload, workers } = await page({ next });
    once(reload);
    expect(workers.looks).toBe(0);
  });

  it('says that a new version is ready when it is in use, and a tap brings it', async () => {
    let answer: (version: string) => void = () => undefined;
    const { reload, update } = await page({ next: () => new Promise((done) => (answer = done)) });
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    answer('b');
    await calm();
    never(reload);
    expect(update.state).toBe('ready');
    await update.apply();
    once(reload);
  });

  it('is loaded once, and not again a moment later when that did not help', async () => {
    once((await page({ next })).reload);
    const again = await page({ next });
    never(again.reload);
    expect(again.update.state).toBe('ready');
  });

  it('still lets a worker that waits take over first', async () => {
    const workers = new FakeWorkers();
    const waiting = workers.arrive();
    waiting.answer = () => undefined;
    const { reload, update } = await page({ next }, workers);
    expect(waiting.heard).toEqual([{ t: 'skip' }]);
    never(reload);
    expect(update.state).toBe('ready');
    workers.takeOver();
    await calm();
    once(reload);
  });

  it('asks once, and only where a worker serves it, so that no request goes out', async () => {
    const ask = vi.fn(() => Promise.resolve('a'));
    const { reload, update } = await page({ next: ask });
    await away(MINUTE);
    expect(ask).toHaveBeenCalledOnce();
    expect(update.state).toBe('none');
    never(reload);
    const other = vi.fn(next);
    never((await page({ next: other }, new FakeWorkers(false))).reload);
    expect(other).not.toHaveBeenCalled();
  });

  it('is left alone when nobody says which version it would be, or it has ended', async () => {
    const { reload, update } = await page({ next: () => Promise.resolve(null) });
    never(reload);
    expect(update.state).toBe('none');
    let answer: (version: string) => void = () => undefined;
    const ended = await page({ next: () => new Promise((done) => (answer = done)) });
    ended.update.stop();
    answer('b');
    await calm();
    expect(ended.update.state).toBe('none');
  });
});

describe('a link that was just opened', () => {
  const G = '0199f2a0-0000-7000-a000-000000000001';
  const LINK = `/g/${G}#AbCdEfGhIjKlMnOpQrSt-_`;
  const INVITE = `/i/${'b'.repeat(22)}#${'c'.repeat(43)}`;
  const before = location.pathname + location.search;
  /** Opens a link as a page does, and says where the page is when it loads again. */
  function openLink(link: string): { reload: () => void; at: string[] } {
    history.replaceState(null, '', link);
    watchLinks(() => undefined);
    expect(opened.link).not.toBeNull();
    expect(location.hash).toBe('');
    const at: string[] = [];
    return { reload: () => void at.push(location.pathname + location.hash), at };
  }
  afterEach(() => {
    opened.clear();
    history.replaceState(null, '', before);
  });

  it('keeps the page from loading by itself until its screen is done with it', async () => {
    const { reload, at } = openLink(LINK);
    const workers = new FakeWorkers();
    const next = workers.arrive();
    const { update } = await page({ reload }, workers);
    await away(MINUTE);
    expect(next.heard).toEqual([]);
    expect(at).toEqual([]);
    expect(update.state).toBe('ready');
    opened.clear();
    await away(MINUTE);
    expect(at).toEqual([`/g/${G}`]);
  });

  it('lets the new version come at once when its screen is done within the first moments', async () => {
    const { reload, at } = openLink(LINK);
    const workers = new FakeWorkers();
    workers.arrive();
    await page({ reload }, workers);
    expect(at).toEqual([]);
    opened.clear();
    // It asks for the lock of all tabs first, and the browser answers in its own time.
    await vi.waitFor(() => expect(at).toEqual([`/g/${G}`]));
  });

  it('is in the address again when another tab brings the new version', async () => {
    const { reload, at } = openLink(LINK);
    const { workers } = await page({ reload });
    await pass(5 * SECOND);
    workers.arrive();
    workers.takeOver();
    await calm();
    expect(at).toEqual([LINK]);
  });

  it('is in the address again after a tap, also when the app shows something else by then', async () => {
    const { reload, at } = openLink(INVITE);
    const { workers, update } = await page({ reload });
    await pass(5 * SECOND);
    history.replaceState(null, '', '/');
    workers.arrive();
    await update.apply();
    await calm();
    expect(at).toEqual([INVITE]);
  });

  it('is in the address again when the server refuses this version', async () => {
    const { reload, at } = openLink(LINK);
    await refuse(await page({ reload, next: () => Promise.resolve('b') }));
    expect(at).toEqual([LINK]);
  });
});

describe('a hold', () => {
  it.each(['codes', 'signup', 'typing', 'session', 'leaving'] as const)(
    'for %s puts off what would come by itself, until it ends',
    async (why) => {
      const { workers, reload, update } = await page();
      const free = hold(update, why);
      expect(update.isHeld(why)).toBe(true);
      const next = workers.arrive();
      await away(61 * SECOND);
      never(reload);
      expect(next.heard).toEqual([]);
      free();
      free();
      expect(update.isHeld(why)).toBe(false);
      await pass(SECOND);
      once(reload);
    },
  );

  it('goes on into the next one that opens at once, as from a sign-up to its codes', async () => {
    const { workers, reload, update } = await page();
    await pass(5 * SECOND);
    const first = hold(update, 'session');
    workers.arrive();
    workers.takeOver();
    first();
    await pass(400);
    never(reload);
    const second = hold(update, 'codes');
    await pass(10 * MINUTE);
    never(reload);
    second();
    await pass(SECOND);
    once(reload);
  });

  it('ends only when every one has ended', async () => {
    const { workers, reload, update } = await page();
    const [codes, typing, more] = [
      hold(update, 'codes'),
      hold(update, 'typing'),
      hold(update, 'typing'),
    ];
    workers.arrive();
    await away(MINUTE);
    // One that is let go of twice counts once.
    for (const free of [codes, typing, typing]) {
      free();
      await pass(SECOND);
    }
    expect(update.isHeld('typing')).toBe(true);
    never(reload);
    more();
    await pass(SECOND);
    once(reload);
  });

  it('brings nothing any more once the page is closed', async () => {
    const { workers, reload, update } = await page();
    const free = hold(update);
    const next = workers.arrive();
    await calm();
    update.stop();
    free();
    await pass(MINUTE);
    expect(next.heard).toEqual([]);
    never(reload);
  });

  it('that opens just when the last one is let go of keeps the page as well', async () => {
    const { workers, reload, update } = await page();
    const free = hold(update);
    workers.arrive();
    await calm();
    free();
    let looks = 0;
    await timers.pass(SECOND, async () => {
      // The browser is freeing the lock at the second look.
      if ((looks += 1) === 2) hold(update, 'codes');
      await calm();
    });
    never(reload);
    expect(await navigator.locks.request(HOLD_LOCK, { ifAvailable: true }, (l) => l)).toBeNull();
  });

  it('does not bring what was put off when the saved change waits to be sent by then', async () => {
    const { workers, reload, update } = await page();
    const free = hold(update);
    workers.arrive();
    await away(MINUTE);
    await pass(5 * SECOND);
    app.unsent.waiting = 1;
    free();
    await pass(SECOND);
    never(reload);
    app.unsent.waiting = 0;
    await pass(SECOND);
    never(reload);
  });

  it('keeps this page when another tab brings the new version, and that comes once it ends', async () => {
    const { workers, reload, update } = await page();
    const free = hold(update);
    workers.arrive();
    workers.takeOver();
    await pass(10 * MINUTE);
    never(reload);
    // The files of this version are gone, so it does not wait for changes either.
    app.unsent.waiting = 1;
    free();
    await pass(SECOND);
    once(reload);
  });

  it('puts off a tap, and does not touch the files of this page before', async () => {
    const { workers, reload, update } = await page();
    await pass(5 * SECOND);
    const free = hold(update);
    const next = workers.arrive();
    await update.apply();
    await pass(MINUTE);
    expect(next.heard).toEqual([]);
    never(reload);
    free();
    await pass(SECOND);
    once(reload);
  });

  it('in another tab stops what comes by itself until the next chance, and not a tap', async () => {
    const { workers, reload } = await page();
    await pass(5 * SECOND);
    const free = shareLock(HOLD_LOCK);
    letGo.push(free);
    const next = workers.arrive();
    await away(MINUTE);
    expect(next.heard).toEqual([]);
    void free();
    await pass(10 * SECOND);
    never(reload);
    await away(MINUTE);
    once(reload);
    memory.clear();
    const other = await page();
    await pass(5 * SECOND);
    letGo.push(shareLock(HOLD_LOCK));
    other.workers.arrive();
    await other.update.apply();
    once(other.reload);
  });

  it('here is seen by the other tabs, and by nobody once it has ended', async () => {
    const { update } = await page();
    const isShared = async (): Promise<boolean> =>
      ((await navigator.locks.query()).held ?? []).some(({ name }) => name === HOLD_LOCK);
    const free = hold(update);
    await calm();
    expect(await isShared()).toBe(true);
    free();
    await pass(SECOND);
    expect(await isShared()).toBe(false);
  });

  it('that opens while the lock is asked for stops it', async () => {
    const { workers, reload, update } = await page();
    await pass(5 * SECOND);
    const next = workers.arrive();
    isVisible = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await pass(MINUTE);
    isVisible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    hold(update);
    await calm();
    expect(next.heard).toEqual([]);
    never(reload);
  });

  it('keeps the database from being given to another tab', async () => {
    const { update } = await page();
    await update.free();
    const free = hold(update);
    let isFree = false;
    void update.free().then(() => (isFree = true));
    await pass(MINUTE);
    expect(isFree).toBe(false);
    free();
    await pass(SECOND);
    expect(isFree).toBe(true);
  });
});

describe('a version that the server refuses', () => {
  it('goes at once, whatever waits to be sent and whatever other tabs hold', async () => {
    app.unsent.waiting = 5;
    letGo.push(shareLock(HOLD_LOCK));
    const here = await page();
    await pass(5 * SECOND);
    const next = here.workers.arrive();
    await refuse(here);
    expect(here.workers.looks).toBe(1);
    expect(next.heard).toEqual([{ t: 'skip' }]);
    once(here.reload);
  });

  it('waits for the new one to have its files', async () => {
    const here = await page();
    here.workers.find = () => {
      here.workers.begin();
      return Promise.resolve();
    };
    await refuse(here);
    never(here.reload);
    here.workers.arrive();
    await calm();
    once(here.reload);
  });

  it('is asked for at every round, and looks only once', async () => {
    const here = await page();
    for (let n = 0; n < 5; n += 1) {
      await refuse(here);
      await pass(30 * SECOND);
    }
    expect(here.workers.looks).toBe(1);
  });

  it('says that it is held, and goes when that ends', async () => {
    const here = await page();
    await pass(5 * SECOND);
    const free = hold(here.update, 'codes');
    const next = here.workers.arrive();
    await refuse(here);
    expect(here.update.state).toBe('held');
    // The server asked for it, and not the person.
    expect(here.update.asked).toBe(false);
    await here.update.apply();
    await pass(10 * MINUTE);
    never(here.reload);
    expect(next.heard).toEqual([]);
    free();
    await pass(SECOND);
    once(here.reload);
  });

  it('says that it is stuck when there is no other, and tries again every five minutes', async () => {
    const here = await page();
    await refuse(here);
    expect(here.update.state).toBe('stuck');
    await pass(4 * MINUTE);
    expect(here.workers.looks).toBe(1);
    await pass(MINUTE);
    expect(here.workers.looks).toBe(2);
    expect(here.update.state).toBe('stuck');
    here.workers.arrive();
    await pass(5 * MINUTE);
    once(here.reload);
  });

  it('is left alone again once the server takes what it sends', async () => {
    const here = await page();
    await refuse(here);
    app.last = { status: 'done' };
    expect(here.update.state).toBe('none');
    await pass(10 * MINUTE);
    expect(here.workers.looks).toBe(1);
    await refuse(here);
    expect(here.workers.looks).toBe(2);
  });

  it('does not load again for it a second time within a minute', async () => {
    const first = await page();
    await pass(5 * SECOND);
    first.workers.arrive();
    await refuse(first);
    once(first.reload);
    first.update.stop();
    const second = await page();
    await pass(5 * SECOND);
    const next = second.workers.arrive();
    await refuse(second);
    expect(next.heard).toEqual([]);
    never(second.reload);
    expect(second.update.state).toBe('stuck');
    await pass(5 * MINUTE);
    once(second.reload);
  });

  it('goes to the page of the server when no worker serves it', async () => {
    const newest = vi.fn(() => Promise.resolve<string | null>('b'));
    for (const workers of [undefined, new FakeWorkers(false)]) {
      memory.clear();
      if (workers !== undefined) workers.find = () => Promise.reject(new TypeError('no'));
      const here = await page({ newest, ...(workers ? {} : { workers }) }, workers);
      await refuse(here);
      once(here.reload);
      expect(here.workers.isGone).toBe(false);
      here.update.stop();
    }
  });

  it('takes its worker off the phone when the new one cannot be installed, as without room', async () => {
    await caches.open('shell-a');
    await caches.open('receipts');
    const here = await page({ newest: () => Promise.resolve('b') });
    here.workers.find = async () => {
      here.workers.begin();
      await Promise.resolve();
      setTimeout(() => here.workers.fail(), 1);
    };
    await refuse(here);
    await calm();
    expect(here.workers.looks).toBe(2);
    expect(here.workers.isGone).toBe(true);
    once(here.reload);
    expect(await caches.keys()).toEqual(['receipts']);
    await caches.delete('receipts');
  });

  it('does not load again when a hold opened while its worker was taken off', async () => {
    const here = await page({ newest: () => Promise.resolve('b') });
    here.workers.find = () => Promise.reject(new TypeError('no'));
    let isOff = (): void => undefined;
    here.workers.registration.unregister = () => new Promise((done) => (isOff = () => done(true)));
    await refuse(here);
    const free = hold(here.update);
    isOff();
    await calm();
    never(here.reload);
    expect(here.update.state).toBe('held');
    free();
    await pass(SECOND);
    once(here.reload);
  });

  it('gets the page of its worker when that is newer than the page', async () => {
    // It began while another tab brought the new version, so it takes that worker for its own.
    let version: string | null = null;
    const here = await page({ next: () => Promise.resolve(version) });
    version = 'b';
    await refuse(here);
    expect(here.workers.isGone).toBe(false);
    once(here.reload);
  });

  it('does not take a version that it could not ask for as a newer one', async () => {
    const here = await page({ next: () => Promise.resolve(null) });
    await refuse(here);
    never(here.reload);
    expect(here.update.state).toBe('stuck');
  });

  it('does not load by itself where the tab cannot remember that it did', async () => {
    const refuses = (): never => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    const here = await page({
      next: () => Promise.resolve('b'),
      memory: { getItem: refuses, setItem: refuses },
    });
    await refuse(here);
    await pass(10 * MINUTE);
    never(here.reload);
    expect(here.update.state).toBe('stuck');
  });

  it('says at once that something holds it up, and stays stuck while it tries again', async () => {
    let answer: (version: string | null) => void = () => undefined;
    const newest = (): Promise<string | null> => new Promise((done) => (answer = done));
    const here = await page({ newest });
    here.workers.find = () => Promise.reject(new TypeError('no'));
    const free = hold(here.update);
    await refuse(here);
    expect(here.update.state).toBe('held');
    free();
    await pass(SECOND);
    expect(here.update.state).toBe('none');
    answer(null);
    await calm();
    expect(here.update.state).toBe('stuck');
    await pass(5 * MINUTE);
    expect(here.update.state).toBe('stuck');
    answer('b');
    await calm();
    once(here.reload);
  });

  it('keeps its worker while a hold is open, and lets go of it then', async () => {
    const here = await page({ newest: () => Promise.resolve('b') });
    here.workers.find = () => Promise.reject(new TypeError('no'));
    const free = hold(here.update);
    await refuse(here);
    expect(here.update.state).toBe('held');
    expect(here.workers.isGone).toBe(false);
    free();
    await pass(SECOND);
    expect(here.workers.isGone).toBe(true);
    once(here.reload);
  });

  it.each<[string, string | null, (workers: FakeWorkers) => Promise<void>]>([
    ['there is no network', null, () => Promise.reject(new TypeError('no'))],
    ['the server has no other', 'a', () => Promise.reject(new TypeError('no'))],
    ['the browser found nothing wrong', 'b', () => Promise.resolve()],
    ['the new one is slow', 'b', (workers) => Promise.resolve(void workers.begin())],
    ['the browser does not answer', 'b', () => new Promise(() => undefined)],
  ])('keeps its worker when %s', async (_what, there, find) => {
    const here = await page({ newest: () => Promise.resolve(there) });
    here.workers.find = () => find(here.workers);
    await refuse(here);
    await pass(5 * MINUTE + SECOND);
    expect(here.workers.isGone).toBe(false);
    never(here.reload);
  });
});

describe('the ports of the running app', () => {
  afterEach(() => vi.unstubAllGlobals());
  const ports = (): UpdatePorts => new Updates()['p'];

  it('load this page, and know its build', () => {
    expect(ports().reload).toBe(reloadPage);
    expect(ports().build).toBe(__PK_BUILD_ID__);
    expect(__PK_BUILD_ID__).not.toBe('');
  });

  it('ask the server for its version, and the worker for the one that loading again brings', async () => {
    const fetched = vi.fn((path: string, o: RequestInit) =>
      Promise.resolve(
        Response.json({ version: path.endsWith('?server') ? 'c' : 'b', of: o.cache }),
      ),
    );
    vi.stubGlobal('fetch', fetched);
    expect(await ports().newest()).toBe('c');
    expect(await ports().next()).toBe('b');
    expect(fetched.mock.calls.map(([path, { cache }]) => [path, cache])).toEqual([
      ['/_app/version.json?server', 'no-store'],
      ['/_app/version.json', 'no-store'],
    ]);
  });

  it.each([
    ['nothing', () => Promise.reject(new TypeError('no'))],
    ['the page', () => Promise.resolve(new Response('<!doctype html>'))],
    ['another shape', () => Promise.resolve(Response.json({ version: 1 }))],
  ])('know of no version when the answer is %s', async (_, answer) => {
    vi.stubGlobal('fetch', answer);
    expect(await ports().newest()).toBeNull();
  });
});

describe('with the real app', () => {
  let world: World;
  beforeEach(() => (world = new World()));
  afterEach(() => world.end());

  it('comes although a refused change is still there, which stays', async () => {
    const real = await world.started();
    await world.network(false);
    await real.create({ ...addBill(1), g: uuid('group', 99) });
    await world.network(true);
    await world.pass(31 * SECOND);
    expect(real.unsent.blocked).toBe(1);
    expect(real.unsent.waiting).toBe(0);
    const { reload } = await brings(real);
    once(reload);
    expect(await real.store.outbox()).toHaveLength(1);
  });

  it('comes to a signed-out phone that keeps two changes, which stay', async () => {
    const real = await world.started();
    await world.network(false);
    for (const n of [1, 2]) await real.create(addBill(n));
    world.session = null;
    await world.network(true);
    await world.pass(31 * SECOND);
    expect(real.phase).toBe('signed_out');
    expect(real.unsent).toMatchObject({ waiting: 0, kept: 2 });
    const { reload } = await brings(real);
    once(reload);
    expect(await real.store.outbox()).toHaveLength(2);
  });

  /** Lets a new version arrive at a page that shows the app, and lets the person come back to it. */
  async function brings(real: Awaited<ReturnType<World['started']>>): Promise<Page> {
    const here = await page();
    here.update.start(real);
    await pass(5 * SECOND);
    here.workers.arrive();
    await calm();
    never(here.reload);
    await away(MINUTE);
    return here;
  }
});
