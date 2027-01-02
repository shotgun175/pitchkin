import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../../src/lib/app/app.svelte';
import { watchReturn } from '../../../src/lib/app/page';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import You from '../../../src/lib/ui/You.svelte';
import { OUTBOX_LOCK } from '../../../src/lib/sync';
import GroupsHost from '../fixtures/GroupsHost.svelte';
import { find } from '../ui/look';
import { MOM, World } from './tab';

/** Lets the browser put the page away whole, or bring it back; no test browser does that by itself. */
const turn = (what: 'pagehide' | 'pageshow', persisted = true): unknown =>
  dispatchEvent(new PageTransitionEvent(what, { persisted }));
const isSeen = (one: Element = document.body): boolean =>
  getComputedStyle(one).visibility === 'visible';
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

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

  it('is there again also when the browser says that it loads anew', async () => {
    const look = vi.fn(() => Promise.resolve());
    stop = watchReturn(look);
    turn('pagehide');
    turn('pageshow', false);
    expect(look).toHaveBeenCalledOnce();
    await expect.poll(isSeen).toBe(true);
  });

  describe('has the focus', () => {
    let main: HTMLElement;
    beforeEach(() => {
      main = document.createElement('main');
      main.innerHTML = '<h1 tabindex="-1">One</h1><input />';
      document.body.append(main);
    });
    afterEach(() => main.remove());
    /** Puts the page away and brings it back, with something that happens in between. */
    async function goAndCome(meanwhile: () => void = () => undefined): Promise<void> {
      stop = watchReturn(async () => {
        meanwhile();
        await pause(20);
      });
      turn('pagehide');
      // Some browsers take the focus from what cannot be seen, and the others only later.
      (document.activeElement as HTMLElement | null)?.blur();
      turn('pageshow');
      await expect.poll(isSeen).toBe(true);
    }
    const other = (): void => void (main.innerHTML = '<h1 tabindex="-1">Two</h1>');

    it('where it was', async () => {
      const field = find(main, 'input');
      field.focus();
      await goAndCome();
      expect(document.activeElement).toBe(field);
    });

    it('where it was also after it was put away twice before anything was seen', async () => {
      const field = find(main, 'input');
      field.focus();
      stop = watchReturn(() => pause(20));
      turn('pagehide');
      field.blur();
      for (const what of ['pageshow', 'pagehide', 'pageshow'] as const) turn(what);
      await expect.poll(isSeen).toBe(true);
      expect(document.activeElement).toBe(field);
    });

    it('at the heading when what had it is gone', async () => {
      find(main, 'input').focus();
      await goAndCome(other);
      expect(document.activeElement).toBe(find(main, 'h1'));
    });

    it.each<[string, (field: HTMLInputElement) => void]>([
      ['hidden', (field) => (field.hidden = true)],
      ['invisible', (field) => (field.style.visibility = 'hidden')],
      ['disabled', (field) => (field.disabled = true)],
    ])('at the heading when what had it is %s and no frame was drawn since', async (_, change) => {
      const field = find<HTMLInputElement>(main, 'input');
      field.focus();
      stop = watchReturn(() => Promise.resolve());
      turn('pagehide');
      change(field);
      turn('pageshow');
      await Promise.resolve();
      expect(isSeen()).toBe(true);
      // A browser takes the focus from such an element only with the next frame, and still names it until then.
      await pause(50);
      expect(document.activeElement).toBe(find(main, 'h1'));
    });

    it('at the heading of another screen also when nothing had it', async () => {
      await goAndCome(other);
      expect(document.activeElement).toBe(find(main, 'h1'));
    });

    it('at the title of the inner one of two sheets when what had it is gone', async () => {
      main.innerHTML =
        '<h1 tabindex="-1">One</h1><dialog><h2 tabindex="-1">Outer</h2>' +
        '<dialog><h2 tabindex="-1">Inner</h2><input /></dialog></dialog>';
      const sheets = [...main.querySelectorAll('dialog')];
      for (const one of sheets) one.showModal();
      const field = find(main, 'input');
      field.focus();
      await goAndCome(() => field.remove());
      expect(document.activeElement).toBe(sheets[1]?.querySelector('h2'));
    });

    it('wherever it has gone since, when the look ends after the page was shown without it', async () => {
      const field = find(main, 'input');
      field.focus();
      stop = watchReturn(() => pause(3_300));
      turn('pagehide');
      turn('pageshow');
      await expect.poll(isSeen, { timeout: 3_250 }).toBe(true);
      expect(document.activeElement).toBe(field);
      find(main, 'h1').focus();
      await pause(500);
      expect(document.activeElement).toBe(find(main, 'h1'));
    });

    it('nowhere when nothing had it and the screen is the same', async () => {
      await goAndCome();
      expect(document.activeElement).toBe(document.body);
    });
  });
});

describe('the app in such a page', () => {
  let world: World;
  beforeEach(async () => {
    localStorage.clear();
    world = new World();
    await i18n.use('en');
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

  it('shows nothing of the phone when another tab has begun to sign it out', async () => {
    const app = await world.started();
    await world.quiet();
    expect(app.phase).toBe('ready');
    // What this page would be, the moment it can be seen again.
    const first = new Promise<App['phase']>((done) => {
      const seen = new MutationObserver(() => {
        if (!isSeen()) return;
        seen.disconnect();
        done(app.phase);
      });
      seen.observe(document.documentElement, { attributeFilter: ['data-away'] });
    });
    turn('pagehide');
    // It could not delete the store, which this page still holds.
    localStorage.setItem('pending_signout', 'here:1');
    turn('pageshow');
    expect(await first).toBe('ended');
    expect(app.reason).toBe('other_tab');
  });

  describe('while another tab counts what a sign-out would lose', () => {
    /** Begins a sign-out in another tab, which holds the queue until the function that it gives is called. */
    async function count(): Promise<() => void> {
      let letGo: () => void = () => undefined;
      const held = new Promise<void>((done) => (letGo = done));
      await new Promise<void>((begun) => {
        void navigator.locks.request(OUTBOX_LOCK, () => {
          begun();
          return held;
        });
      });
      localStorage.setItem('pending_signout', 'here:1');
      return letGo;
    }

    it('goes on when that tab takes it back, because the person has to be asked again', async () => {
      const app = await world.started();
      const letGo = await count();
      turn('pagehide');
      turn('pageshow');
      await pause(300);
      expect(isSeen()).toBe(false);
      localStorage.removeItem('pending_signout');
      letGo();
      await expect.poll(isSeen).toBe(true);
      await world.quiet();
      expect(app.phase).toBe('ready');
    });

    it('stays covered, however long that takes', async () => {
      const app = await world.started();
      const letGo = await count();
      turn('pagehide');
      turn('pageshow');
      await pause(3_400);
      expect(isSeen()).toBe(false);
      letGo();
      await expect.poll(isSeen).toBe(true);
      expect(app.phase).toBe('ended');
    });
  });

  it('is there after 3 seconds when its own sign-out waits for a server that never answers', async () => {
    localStorage.setItem('pending_signout', 'here:1');
    world.isOnline = false;
    const app = await world.started();
    expect(app.pending).toBe(true);
    world.isOnline = true;
    let letGo: () => void = () => undefined;
    const held = new Promise<null>((done) => (letGo = () => done(null)));
    const asked = vi.fn();
    world.before = () => {
      asked();
      return held;
    };
    turn('pagehide');
    turn('pageshow');
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await pause(2_000);
    expect(isSeen()).toBe(false);
    await expect.poll(isSeen, { timeout: 2_000 }).toBe(true);
    // Nothing of the phone is left to be seen by then.
    expect(app).toMatchObject({ pending: true, phase: 'signed_out', identity: null });
    letGo();
    await world.quiet();
  });

  it('has the focus at the heading that came while the page was covered', async () => {
    const app = await world.started();
    await render(GroupsHost, { app });
    await expect.poll(() => document.querySelectorAll('main li a').length).toBe(1);
    find(document.body, 'main li a').focus();
    turn('pagehide');
    localStorage.setItem('pending_signout', 'here:1');
    turn('pageshow');
    await expect.poll(isSeen).toBe(true);
    await expect.poll(() => app.phase).toBe('ended');
    await expect.poll(() => document.activeElement?.textContent).toBe("You're signed out");
    expect(document.activeElement?.matches('main h1')).toBe(true);
  });

  describe('with an open sheet', () => {
    let sheet: HTMLDialogElement;
    beforeEach(async () => {
      await render(You, { app: await world.started() });
      await world.quiet();
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect.poll(() => document.querySelector('dialog[open]')).not.toBeNull();
      sheet = find<HTMLDialogElement>(document.body, 'dialog[open]');
      // Until it takes taps.
      await pause(450);
    });

    it('covers that too, and lets nobody tap it', async () => {
      const buttons = [...sheet.querySelectorAll('button')];
      expect(buttons.length).toBeGreaterThan(2);
      const under = (): (Element | null)[] =>
        buttons.map((one) => {
          const { x, y, width, height } = one.getBoundingClientRect();
          return (
            document.elementFromPoint(x + width / 2, y + height / 2)?.closest('dialog') ?? null
          );
        });
      expect(under()).toEqual(buttons.map(() => sheet));
      turn('pagehide');
      expect([sheet, ...buttons].filter((one) => isSeen(one))).toEqual([]);
      expect(under()).toEqual(buttons.map(() => null));
      turn('pageshow');
      await expect.poll(() => isSeen(sheet)).toBe(true);
      expect(sheet.open).toBe(true);
      expect(under()).toEqual(buttons.map(() => sheet));
    });

    it('has the focus in it again', async () => {
      const last = find(sheet, '.actions button:last-child');
      last.focus();
      turn('pagehide');
      last.blur();
      turn('pageshow');
      await expect.poll(() => isSeen(sheet)).toBe(true);
      expect(document.activeElement).toBe(last);
    });

    it('has the focus at the title of the sheet when what had it is gone', async () => {
      const last = find(sheet, '.actions button:last-child');
      last.focus();
      turn('pagehide');
      last.setAttribute('hidden', '');
      last.style.display = 'none';
      turn('pageshow');
      await expect.poll(() => isSeen(sheet)).toBe(true);
      expect(document.activeElement).toBe(find(sheet, 'h2'));
    });
  });
});
