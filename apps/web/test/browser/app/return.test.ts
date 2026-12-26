import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchReturn } from '../../../src/lib/app/page';
import '../ui/look';
import { MOM, World } from './tab';

/** Lets the browser put the page away whole, or bring it back; no test browser does that by itself. */
const turn = (what: 'pagehide' | 'pageshow', persisted = true): unknown =>
  dispatchEvent(new PageTransitionEvent(what, { persisted }));
const isSeen = (): boolean => getComputedStyle(document.body).visibility === 'visible';

describe('a page that comes back out of the memory of the browser', () => {
  let stop: () => void = () => undefined;
  afterEach(() => stop());

  it('shows nothing before it has looked at who is here', async () => {
    let end: () => void = () => undefined;
    const look = vi.fn(() => new Promise<void>((done) => (end = done)));
    stop = watchReturn(look);
    turn('pagehide');
    expect(isSeen()).toBe(false);
    turn('pageshow');
    expect(look).toHaveBeenCalledTimes(1);
    await new Promise((done) => setTimeout(done, 50));
    expect(isSeen()).toBe(false);
    end();
    await expect.poll(isSeen).toBe(true);
  });

  it('is there again also when the look fails', async () => {
    stop = watchReturn(() => Promise.reject(new Error('no_store')));
    turn('pagehide');
    turn('pageshow');
    await expect.poll(isSeen).toBe(true);
  });

  it('is there again also when the look never ends', async () => {
    vi.useFakeTimers();
    try {
      stop = watchReturn(() => new Promise<void>(() => undefined));
      turn('pagehide');
      turn('pageshow');
      await vi.advanceTimersByTimeAsync(2_900);
      expect(isSeen()).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(isSeen()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays covered when it was put away again before the look was over', async () => {
    const ends: (() => void)[] = [];
    stop = watchReturn(() => new Promise<void>((done) => ends.push(done)));
    for (const what of ['pagehide', 'pageshow', 'pagehide', 'pageshow'] as const) turn(what);
    ends[0]?.();
    await new Promise((done) => setTimeout(done, 50));
    expect(isSeen()).toBe(false);
    ends[1]?.();
    await expect.poll(isSeen).toBe(true);
  });

  it('is left alone when it loads anew', () => {
    const look = vi.fn(() => Promise.resolve());
    stop = watchReturn(look);
    turn('pagehide', false);
    turn('pageshow', false);
    expect(isSeen()).toBe(true);
    expect(look).not.toHaveBeenCalled();
  });
});

describe('the app in such a page', () => {
  let world: World;
  beforeEach(() => {
    localStorage.clear();
    world = new World();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    await world.end();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('asks at once who is here, however short the time was', async () => {
    world.session = MOM;
    const app = await world.started();
    await world.quiet();
    // Somebody signed out elsewhere, and this page could not hear of it.
    world.session = null;
    const { length } = world.syncs;
    turn('pagehide');
    turn('pageshow');
    // Far less than the time after which a page asks by itself.
    await world.pass(5_000);
    expect(world.syncs.length).toBeGreaterThan(length);
    await expect.poll(() => app.phase).toBe('signed_out');
    await expect.poll(isSeen).toBe(true);
  });
});
