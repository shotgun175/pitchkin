import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { App } from '../../../src/lib/app/app.svelte';
import { begin } from '../../../src/lib/app/begin';
import { leave, type Go } from '../../../src/lib/app/leave.svelte';
import { opened, type Link } from '../../../src/lib/app/links';
import { hold, isHeld, type HoldReason } from '../../../src/lib/app/update.svelte';
import { deleteDatabase, newName, until } from '../db/names';
import { G } from '../../node/sync/helpers/make';
import LeaveHost from '../fixtures/LeaveHost.svelte';
import { expectNoAxe } from '../ui/axe';
import { expectNoOverflow, find, smallTargets } from '../ui/look';
import { World } from './tab';

const PATH = '/activity';
const LINK: Link = { kind: 'invite', id: 'owner', secret: 'x'.repeat(43) };
const GROUP: Link = { kind: 'group', id: G, secret: 'L'.repeat(22) };
/** For how long a sheet does not listen. */
const DEAF = 450;

/** What the service worker says when somebody tapped a notice. */
const tapNotice = (path = PATH): void => {
  const data = { t: 'open', path };
  navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data }));
};

const name = newName();
const app = new App({ name, transport: { send: () => Promise.resolve({ kind: 'offline' }) } });
const go = vi.fn<Go>();
// The page hears of its worker once, however many tests there are.
beforeAll(() => begin(go, () => app));
afterAll(async () => {
  app.close();
  await deleteDatabase(name);
});
afterEach(() => {
  leave.stay();
  opened.clear();
  go.mockReset();
});

it('goes where the last tap leads once the router is there, and not before', () => {
  tapNotice('/you');
  tapNotice();
  expect(go).not.toHaveBeenCalled();
  leave.arrived();
  expect(go.mock.calls).toEqual([[PATH]]);
  leave.arrived();
  expect(go).toHaveBeenCalledOnce();
});

it('opens a link that the person gave to the app, and asks nothing', () => {
  const letGo = hold('typing');
  tapNotice();
  expect(leave.asks).toBe(true);
  leave.open(LINK);
  letGo();
  expect(leave.asks).toBe(false);
  expect(opened.link).toEqual(LINK);
  // The secret is in no address.
  expect(go.mock.calls).toEqual([['/i/owner']]);
});

it('goes on from a screen that is done, takes its place, and asks nothing', () => {
  const letGo = hold('session');
  tapNotice();
  expect(leave.asks).toBe(true);
  leave.done('/g/one');
  expect(leave.asks).toBe(false);
  expect(go.mock.calls).toEqual([['/g/one', true]]);
  letGo();
});

describe('the link of a group', () => {
  const { href } = location;
  afterEach(() => history.replaceState(history.state, '', href));
  /** The router shows the screen of a path. */
  const arriveAt = (path: string): void => {
    history.replaceState(history.state, '', path);
    leave.arrived();
  };

  it('is forgotten once its screen was left for another one', () => {
    opened.put(GROUP);
    arriveAt(`/g/${G}`);
    expect(opened.link).toEqual(GROUP);
    arriveAt('/');
    expect(opened.link).toBeNull();
    opened.put(GROUP);
    arriveAt(`/g/${G}/settings`);
    expect(opened.link).toBeNull();
  });

  it.each(['/signin', '/privacy', '/help/safety'])('waits while the person is at %s', (path) => {
    opened.put(GROUP);
    arriveAt(path);
    expect(opened.link).toEqual(GROUP);
    arriveAt(`/g/${G}`);
    expect(opened.link).toEqual(GROUP);
  });

  it('is not the invite, whose screens see to it themselves', () => {
    opened.put(LINK);
    arriveAt('/you');
    expect(opened.link).toEqual(LINK);
  });
});

it.each<[string, Link, string, boolean]>([
  ['an invite has done its work', LINK, '/', false],
  ['a link of another group too', { ...LINK, kind: 'group', id: 'two' }, '/g/one', false],
  [
    'that of the group it leads to is still needed',
    { ...LINK, kind: 'group', id: 'one' },
    '/g/one',
    true,
  ],
])('is done, and %s', (_what, link, path, isKept) => {
  leave.arrived();
  leave.open(link);
  leave.done(path);
  expect(opened.link).toEqual(isKept ? link : null);
  expect(go).toHaveBeenLastCalledWith(path, true);
});

describe('a tap on a notice while the app is open', () => {
  it('goes where the notice leads', () => {
    tapNotice();
    expect(go.mock.calls).toEqual([[PATH]]);
    expect(leave.asks).toBe(false);
  });

  it('goes nowhere when it does not say where', () => {
    for (const data of [null, { t: 'open' }, { t: 'pushed', path: PATH }])
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data }));
    expect(go).not.toHaveBeenCalled();
    expect(leave.asks).toBe(false);
  });

  it('does nothing when the screen is there already', () => {
    const letGo = hold('typing');
    tapNotice(location.pathname);
    expect(leave.asks).toBe(false);
    // The last tap counts, and there is nothing to leave any more.
    tapNotice();
    expect(leave.asks).toBe(true);
    tapNotice(location.pathname);
    letGo();
    expect(go).not.toHaveBeenCalled();
    expect(leave.asks).toBe(false);
  });

  it('does not ask for the link of a group that nobody has begun to use', () => {
    opened.put(GROUP);
    tapNotice();
    expect(leave.asks).toBe(false);
    expect(go.mock.calls).toEqual([[PATH]]);
    leave.arrived();
    expect(opened.link).toBeNull();
  });

  it('asks first when something is typed on the screen of the link of a group', () => {
    opened.put(GROUP);
    const letGo = hold('typing');
    tapNotice();
    expect(leave.asks).toBe(true);
    expect(go).not.toHaveBeenCalled();
    leave.stay();
    expect(opened.link).toEqual(GROUP);
    letGo();
  });

  it('asks first while an invite is open, which nothing leads back to', () => {
    opened.put(LINK);
    tapNotice();
    expect(leave.asks).toBe(true);
    leave.stay();
    expect(opened.link).toEqual(LINK);
    expect(go).not.toHaveBeenCalled();
    tapNotice();
    leave.agree();
    expect(go.mock.calls).toEqual([[PATH]]);
    expect(opened.link).toBeNull();
  });

  it('keeps a new version waiting until the person has answered and the screen is there', async () => {
    let arrive = (): void => undefined;
    go.mockReturnValue(new Promise<void>((done) => (arrive = done)));
    const letGo = hold('typing');
    tapNotice();
    tapNotice('/you');
    letGo();
    expect(isHeld('leaving')).toBe(true);
    leave.stay();
    expect(isHeld('leaving')).toBe(false);
    tapNotice();
    expect(leave.asks).toBe(false);
    expect(isHeld('leaving')).toBe(true);
    arrive();
    await until(() => !isHeld('leaving'));
  });

  it('is no longer asked about once another screen has come', () => {
    const letGo = hold('typing');
    tapNotice();
    leave.arrived();
    letGo();
    expect(leave.asks).toBe(false);
    expect(go).not.toHaveBeenCalled();
  });

  describe('while the question is open', () => {
    let world: World;
    let letGo: () => void;
    let phone: App;
    beforeEach(async () => {
      world = new World();
      phone = await world.started();
      letGo = hold('typing');
      tapNotice();
      expect(leave.asks).toBe(true);
    });
    afterEach(async () => {
      letGo();
      await world.end();
    });

    it('stays asked through the rounds of the sync', async () => {
      await world.pass(65_000);
      expect(world.syncs.length).toBeGreaterThan(1);
      expect(leave.asks).toBe(true);
      // As when a notice is tapped over a link while the app still starts.
      await world.started();
      expect(leave.asks).toBe(true);
    });

    it('is no longer asked when the session is over', async () => {
      world.session = null;
      await world.pass(31_000);
      expect(phone.phase).toBe('signed_out');
      expect(leave.asks).toBe(false);
    });

    it('is no longer asked when the phone is signed out', async () => {
      await phone.signOut({ waiting: 0, blocked: 0 });
      expect(phone.phase).not.toBe('ready');
      expect(leave.asks).toBe(false);
    });
  });

  /** Types into a form and taps a notice; gives the question, once it listens. */
  async function typed() {
    const { container, rerender } = await render(LeaveHost, { leave });
    const field = find<HTMLInputElement>(container, 'input');
    await userEvent.type(field, 'Dinner');
    expect(isHeld('typing')).toBe(true);
    tapNotice();
    await expect.element(page.getByRole('dialog')).toHaveAccessibleName('Leave this screen?');
    await new Promise((done) => setTimeout(done, DEAF));
    return { container, rerender, field };
  }

  it('asks first when a form holds text, and stays with all of it', async () => {
    const { container, field } = await typed();
    expect(go).not.toHaveBeenCalled();
    await expectNoAxe(container);
    expect(smallTargets(container.querySelector('dialog') as Element)).toEqual([]);
    expectNoOverflow(container.querySelector('dialog') as Element);
    await page.getByRole('button', { name: 'Stay here' }).click();
    await until(() => !leave.asks);
    expect(go).not.toHaveBeenCalled();
    expect(field.value).toBe('Dinner');
    expect(document.activeElement).toBe(field);
    // The question is not used up by that.
    tapNotice();
    expect(leave.asks).toBe(true);
  });

  it('stays when the question is closed by its cross', async () => {
    await typed();
    await page.getByRole('button', { name: 'Close' }).click();
    await until(() => !leave.asks);
    expect(go).not.toHaveBeenCalled();
  });

  it('goes once the person agrees, and holds nothing any more', async () => {
    const { rerender } = await typed();
    go.mockImplementation(() => void rerender({ here: false }));
    await page.getByRole('button', { name: 'Leave', exact: true }).click();
    await until(() => !isHeld('typing'));
    expect(go.mock.calls).toEqual([[PATH]]);
    expect(leave.asks).toBe(false);
    tapNotice('/you');
    expect(go).toHaveBeenLastCalledWith('/you');
  });

  it('that comes while the question is open is the one that counts', async () => {
    await typed();
    tapNotice('/you');
    await page.getByRole('button', { name: 'Leave', exact: true }).click();
    expect(go.mock.calls).toEqual([['/you']]);
  });

  it('does not go away under a question that is open, though nothing is held any more', () => {
    const letGo = hold('typing');
    tapNotice();
    letGo();
    tapNotice('/you');
    expect(go).not.toHaveBeenCalled();
    expect(leave.asks).toBe(true);
  });

  it.each<HoldReason>(['codes', 'signup', 'session'])(
    'asks as well when the screen holds the page for %s',
    (why) => {
      const letGo = hold(why);
      tapNotice();
      letGo();
      expect(leave.asks).toBe(true);
      expect(go).not.toHaveBeenCalled();
    },
  );
});
