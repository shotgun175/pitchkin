import type { JoinReply, PhoneOp } from '@pitchkin/engine';
import { HOSTILE_TEXT } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../src/lib/app/app.svelte';
import type { InstallHint } from '../../src/lib/app/install.svelte';
import { opened, type Link } from '../../src/lib/app/links';
import { watchForms } from '../../src/lib/app/typing';
import { askInside, call } from '../../src/lib/auth/api';
import { Joining, type JoiningPorts } from '../../src/lib/groups/join.svelte';
import { i18n } from '../../src/lib/i18n/index.svelte';
import { systemRng } from '../../src/lib/ports/rng';
import OpenedGroup from '../../src/lib/ui/OpenedGroup.svelte';
import Privacy from '../../src/lib/ui/Privacy.svelte';
import Safety from '../../src/lib/ui/Safety.svelte';
import SignIn from '../../src/lib/ui/SignIn.svelte';
import { addBill, addSeat, G, G2, seat } from '../node/sync/helpers/make';
import { addShared, ANA } from '../node/sync/helpers/phone';
import type { Answer } from '../node/auth/web';
import { Door, later as laterIn, refusal } from './app/door';
import { GUEST, World } from './app/tab';
import { expectNoAxe } from './ui/axe';
import { expectNoOverflow, resetPage, smallTargets, THEMES, useTheme } from './ui/look';

const SECRET = 'L'.repeat(22);
const OTHER = 'M'.repeat(22);
const LOST = new TypeError('failed');
/** The end of a day in January, by which a group can be brought back. */
const JANUARY = Date.UTC(2027, 0, 20, 9);

vi.setConfig({ testTimeout: 30_000 });

let world: World;
let door: Door;
let stopForms: () => void;
let given: Link[];
const leave = {
  open: (link: Link): void => {
    given.push(link);
    opened.put(link);
  },
  done: (): void => undefined,
};

beforeEach(async () => {
  world = new World();
  world.session = null;
  world.server.addName(G, seat(3), 'Kim');
  world.server.addName(G, seat(4), 'Bo');
  door = new Door(world);
  given = [];
  stopForms = watchForms();
  await i18n.use('en');
  await page.viewport(390, 664);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  stopForms();
  opened.clear();
  resetPage();
  await world.end();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Waits for something. WebKit on Windows looks at the store slowly. */
const soon = (is: () => void): Promise<void> => vi.waitFor(is, { timeout: 10_000 });
/** What stands in an element, without the signs that hold the direction of a name. */
const wordsOf = (element: HTMLElement | null): string =>
  (element?.innerText ?? '').replace(/[\u2068\u2069]/g, '').replace(/\s+/g, ' ');
const text = (): string => wordsOf(document.body);
const later = (is: () => void): Promise<void> => laterIn(world, is);
const says = (words: string): Promise<void> => soon(() => expect(text()).toContain(words));
const sheet = (): HTMLElement | null => document.querySelector('dialog[open]');
const sheetText = (): string => wordsOf(sheet());
const asks = (words: string): Promise<void> => soon(() => expect(sheetText()).toContain(words));
const heading = (): string => document.querySelector('main h1')?.textContent.trim() ?? '';
const arrow = (): string | null | undefined =>
  document.querySelector('main header a')?.getAttribute('href');
const rows = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('main li')].map((each) =>
    each.innerText.replace(/\s+/g, ' ').trim(),
  );
const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
/** Presses a button with the keyboard, to which a sheet that has just opened listens. */
async function press(name: string | RegExp): Promise<void> {
  await soon(() => expect(button(name).query()).not.toBeNull());
  (button(name).element() as HTMLElement).focus();
  await userEvent.keyboard('{Enter}');
}
const pick = async (name: string): Promise<void> => {
  await soon(() => expect(rows().some((row) => row.startsWith(name))).toBe(true));
  await button(new RegExp(`^${name}`)).click();
};
const field = () => page.getByRole('textbox', { name: 'Your name' });
/** Types a new name and sends it. */
async function typeName(name: string): Promise<void> {
  await soon(() => expect(button("I'm not on the list").query() ?? field().query()).not.toBeNull());
  if (field().query() === null) await button("I'm not on the list").click();
  await field().fill(name);
  await userEvent.keyboard('{Enter}');
}

/** Opens a link of the group in an app. */
async function open(
  app: App,
  o: { secret?: string; hint?: InstallHint; g?: string } = {},
): Promise<ReturnType<typeof render<typeof OpenedGroup>>> {
  const { secret = SECRET, hint = 'none', g = G } = o;
  opened.put({ kind: 'group', id: g, secret });
  return render(OpenedGroup, { app, leave, g, hint });
}
/** A phone on which somebody was a guest as Kim, made changes without a network, and was signed out. */
async function kept(...ops: PhoneOp[]): Promise<App> {
  world.server.enter(G, `d:${GUEST.tag}`, seat(3));
  world.session = GUEST;
  const app = await world.started();
  await world.network(false);
  for (const op of ops) await app.create(op);
  world.session = null;
  await world.network(true);
  await later(() => expect(app.phase).toBe('signed_out'));
  return app;
}
const CLEO = addSeat(1, seat(21), { name: 'Cleo' });
const DARIO = addSeat(2, seat(22), { name: 'Dario' });
const queue = async (app: App): Promise<string[]> => (await app.store.outbox()).map(({ id }) => id);
/** The names of the group on the server. */
const names = (): string[] => door.seats().map(({ name }) => name);

describe('somebody who opens a link for the first time', () => {
  it('hears what this is and who they could be, and is in after two taps', async () => {
    const app = await world.started();
    const { container } = await open(app);
    await soon(() => expect(rows()).toEqual(['Bo', 'Kim']));
    expect(heading()).toBe('Book club');
    expect(container.querySelector('h1 [data-raw]')).not.toBeNull();
    expect(text()).toContain(
      "Pitchkin keeps track of who paid for what. Pick your name and you're in, no account needed.",
    );
    expect(text()).toContain('Anyone with this link can join and see everything in this group.');
    expect(document.documentElement.outerHTML).not.toContain(SECRET);

    await pick('Kim');
    await asks('Join as Kim?');
    expect(sheetText()).toContain("Only pick a name that's yours.");
    expect(door.joins).toEqual([]);
    await press('Join as Kim');
    await later(() => expect(rows()).toContain('Kim You'));
    expect(door.joins).toEqual([{ group: G, secret: SECRET, seat: seat(3), locale: 'en' }]);
    expect(app.identity?.account).toBeNull();
    // The secret is nowhere any more, and the heading of the group has the focus.
    expect(opened.link).toBeNull();
    await soon(() => expect(document.activeElement?.tagName).toBe('H1'));
    expect(sheet()).toBeNull();
  });

  it('stays out when they pick another name after all', async () => {
    await open(await world.started());
    await pick('Kim');
    await press('Pick another name');
    await soon(() => expect(sheet()).toBeNull());
    await pick('Bo');
    await asks('Join as Bo?');
    expect(door.joins).toEqual([]);
  });

  it('types a new name, which needs no question', async () => {
    await open(await world.started());
    await typeName('  Noor ');
    await later(() => expect(rows()).toContain('Noor You'));
    const [join] = door.joins;
    expect(join).toEqual({
      group: G,
      secret: SECRET,
      newSeat: { id: join?.newSeat?.id, name: 'Noor' },
      locale: 'en',
    });
    expect(door.joins).toHaveLength(1);
  });

  it('is asked for a name at once when none is free', async () => {
    world.server.enter(G, 'a:one', seat(3));
    world.server.enter(G, 'a:two', seat(4));
    await open(await world.started());
    await says("What's your name?");
    expect(text()).toContain("Type your name and you're in, no account needed.");
    expect(button("I'm not on the list").query()).toBeNull();
    await expect.element(field()).toBeVisible();
  });

  it('is told what is wrong with a name, before anything is sent', async () => {
    await open(await world.started());
    await typeName(' ');
    await says('Type a name.');
    await typeName('a'.repeat(41));
    await says('Use 40 characters or fewer.');
    expect(door.joins).toEqual([]);
  });

  it('is asked whether they are the one whose name they typed', async () => {
    await open(await world.started());
    await typeName('kím');
    await asks("There's already a Kim on the list. Is that you?");
    expect(door.joins).toEqual([]);
    await press("Yes, that's me");
    await later(() => expect(rows()).toContain('Kim You'));
    expect(door.joins.map((join) => join.seat)).toEqual([seat(3)]);
  });

  it('can be a second one of the same name', async () => {
    await open(await world.started());
    await typeName('Kim');
    await press('No, add another Kim');
    // The list tells people of one name apart by a note.
    await later(() => expect(rows().some((row) => /^Kim.*You/.test(row))).toBe(true));
    expect(door.joins.map((join) => join.newSeat?.name)).toEqual(['Kim']);
    expect(names()).toEqual(['Bo', 'Kim', 'Kim']);
  });

  it('is asked about a name of two alphabets', async () => {
    await open(await world.started());
    await typeName('Аnna');
    await asks("This name mixes alphabets. Check that it isn't a lookalike.");
    expect(door.joins).toEqual([]);
    await press('Join as Аnna');
    await soon(() => expect(door.joins).toHaveLength(1));
  });

  it('is asked once, however often they tap', async () => {
    let letGo = (): void => undefined;
    const waits = new Promise<void>((done) => (letGo = done));
    door.before = async (r) => {
      if (r.path === '/api/join') await waits;
      return null as unknown as Answer;
    };
    const app = await world.started();
    await open(app);
    await pick('Kim');
    await press('Join as Kim');
    await soon(() => expect(door.joins).toHaveLength(1));
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Escape}');
    expect(sheet()).not.toBeNull();
    letGo();
    await later(() => expect(rows()).toContain('Kim You'));
    expect(door.joins).toHaveLength(1);
  });

  it('sees a long list cut short, and all of it after a tap', async () => {
    for (let n = 0; n < 20; n += 1) world.server.addName(G, seat(100 + n), `Person ${100 + n}`);
    await open(await world.started());
    await soon(() => expect(rows()).toHaveLength(12));
    await button('Show all 22 names').click();
    await soon(() => expect(rows()).toHaveLength(22));
  });

  it('shows hostile names as text, within the width', async () => {
    const lines = HOSTILE_TEXT.flatMap(({ line }) => (line === null ? [] : [line.slice(0, 40)]));
    for (const [n, line] of lines.entries()) world.server.addName(G, seat(100 + n), line);
    const { container } = await open(await world.started());
    await button(/^Show all/).click();
    await soon(() => expect(rows()).toHaveLength(lines.length + 2));
    expect(container.querySelectorAll('main li :is(script, img, b, a)')).toHaveLength(0);
    expect(document.documentElement.scrollWidth).toBe(innerWidth);
    expectNoOverflow(container);
  });

  it('can sign in instead, or read about their privacy first', async () => {
    const { container } = await open(await world.started());
    await soon(() => expect(rows()).toHaveLength(2));
    const paths = [...container.querySelectorAll('nav a')].map((each) => each.getAttribute('href'));
    expect(paths).toEqual(['/signin', '/privacy']);
  });

  it.each([
    ['their privacy', Privacy],
    ['what helps against harassment', Safety],
    ['the way to sign in', SignIn],
  ])('come back to the names by the arrow of the page about %s', async (_what, Page) => {
    const app = await world.started();
    const { container, unmount } = await open(app);
    await soon(() => expect(rows()).toHaveLength(2));
    await unmount();
    // The secret is in no address any more, so the arrow has to lead there while the link is open.
    const other = await render(Page as typeof SignIn, {
      app,
      leave: leave as never,
      from: '/privacy',
    });
    expect(arrow()).toBe(`/g/${G}`);
    opened.clear();
    await soon(() => expect(arrow()).toBe('/'));
    await other.unmount();
    expect(container.innerHTML).not.toContain(SECRET);
  });
});

describe('a refusal', () => {
  /** Has the door refuse the next joins. */
  const refuse = (...answers: Answer[]): void => {
    door.before = (r) => (r.path === '/api/join' ? (answers.shift() ?? null) : null);
  };

  it('of a name that an account took shows the names of now', async () => {
    await open(await world.started());
    await pick('Kim');
    world.server.enter(G, 'a:one', seat(3));
    refuse(refusal(422, 'rejected', { reason: 'seat_taken' }));
    await press('Join as Kim');
    await asks('Someone with an account uses that name. Sign in, or pick another.');
    expect(rows()).toEqual(['Bo']);
    await press('Pick another name');
    await soon(() => expect(sheet()).toBeNull());
    await pick('Bo');
    await press('Join as Bo');
    await later(() => expect(rows()).toContain('Bo You'));
  });

  it('of a name that was taken off the list says so', async () => {
    await open(await world.started());
    await pick('Kim');
    refuse(refusal(422, 'rejected', { reason: 'seat_inactive' }));
    await press('Join as Kim');
    await asks('That name was just taken off the list. Pick another.');
    expect(door.asked.map(({ path }) => path)).toEqual([
      '/api/join/peek',
      '/api/join',
      '/api/join/peek',
    ]);
  });

  it('of a new name in a full group keeps what was typed', async () => {
    await open(await world.started());
    await soon(() => expect(rows()).toHaveLength(2));
    refuse(refusal(422, 'rejected', { reason: 'seat_cap' }));
    world.server.addName(G, seat(5), 'Noor B');
    await typeName('Noor');
    await says('This group has no room for a new name. If yours is on the list, pick it.');
    await expect.element(field()).toHaveValue('Noor');
    expect(rows()).toEqual(['Bo', 'Kim', 'Noor B']);
    expect(sheet()).toBeNull();
  });

  it('stays with what was typed when the first name comes meanwhile', async () => {
    world.server.enter(G, 'a:one', seat(3));
    world.server.enter(G, 'a:two', seat(4));
    await open(await world.started());
    await expect.element(field()).toBeVisible();
    refuse(refusal(422, 'rejected', { reason: 'seat_cap' }));
    world.server.addName(G, seat(9), 'Zed');
    await field().fill('Noor');
    await userEvent.keyboard('{Enter}');
    await soon(() => expect(rows()).toEqual(['Zed']));
    await says('This group has no room for a new name.');
    await expect.element(field()).toHaveValue('Noor');
    expect(document.activeElement).toBe(field().element());
  });

  it('for somebody who is signed in does not ask them to sign in', async () => {
    world.session = ANA;
    world.server.leave(G, `a:${ANA.account}`, 'removed');
    await open(await world.started());
    await pick('Kim');
    world.server.enter(G, 'a:one', seat(3));
    refuse(refusal(422, 'rejected', { reason: 'seat_taken' }));
    await press('Join as Kim');
    await asks('Someone with an account uses that name. Pick another.');
    expect(sheetText()).not.toContain('Sign in');
  });

  it('of the name itself stands with the field', async () => {
    await open(await world.started());
    refuse(refusal(422, 'name_invalid'));
    await typeName('Noor');
    await says("That name can't be used.");
    await expect.element(field()).toHaveValue('Noor');
  });

  it.each([
    [86_000, 'Too many tries today. Try again tomorrow.'],
    [30, 'Too many tries. Try again in 1 minute.'],
  ])('for %i seconds says how long to wait', async (retry_after, words) => {
    await open(await world.started());
    refuse(refusal(429, 'rate_limited', { retry_after }));
    await pick('Kim');
    await press('Join as Kim');
    await asks(words);
  });

  it('of a busy group can be tried again', async () => {
    await open(await world.started());
    refuse(refusal(409, 'busy'));
    await pick('Kim');
    await press('Join as Kim');
    await asks("That didn't go through. Try again in a moment.");
    await press('Try again');
    await later(() => expect(rows()).toContain('Kim You'));
  });

  it('of a link that was changed since says where to get the new one', async () => {
    await open(await world.started());
    await pick('Kim');
    world.server.need(G).link = OTHER;
    await press('Join as Kim');
    await soon(() => expect(heading()).toBe("This link doesn't work anymore"));
    expect(text()).toContain('Ask someone in the group for the new one.');
    expect(text()).not.toContain('Book club');
    expect(opened.link).toBeNull();
    expect(sheet()).toBeNull();
    // The screen is another one, and its heading says what became of it.
    await soon(() => expect(document.activeElement).toBe(document.querySelector('main h1')));
    // The refusal has said it, so nobody asks once more.
    expect(door.asked.map(({ path }) => path)).toEqual(['/api/join/peek', '/api/join']);
    // The new one, pasted here, goes on.
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(
      `${__PK_CONFIG__.origin}/g/${G}#${OTHER}`,
    );
    await button('Open a new link').click();
    await soon(() => expect(rows()).toEqual(['Bo', 'Kim']));
    expect(given).toHaveLength(1);
  });
});

describe('a link', () => {
  it('that opens nothing tells no name', async () => {
    await open(await world.started(), { secret: OTHER });
    await soon(() => expect(heading()).toBe("This link doesn't work anymore"));
    expect(opened.link).toBeNull();
    expect(text()).not.toContain('Book club');
  });

  it('that was opened without a network waits for it', async () => {
    const app = await world.started();
    await world.network(false);
    await open(app);
    await says('You need a connection to join.');
    await world.network(true);
    await soon(() => expect(rows()).toEqual(['Bo', 'Kim']));
  });

  it('that the server cannot open now can be tried again', async () => {
    door.before = () => refusal(503, 'maintenance');
    await open(await world.started());
    await says("Pitchkin can't answer right now.");
    door.before = () => null;
    await button('Try again').click();
    await soon(() => expect(rows()).toEqual(['Bo', 'Kim']));
  });

  it('that is dead by the time of the next look shows no names any more', async () => {
    await open(await kept(CLEO, DARIO));
    await soon(() => expect(rows()).toHaveLength(2));
    await world.network(false);
    world.server.need(G).link = OTHER;
    await world.network(true);
    await soon(() => expect(heading()).toBe("This link doesn't work anymore"));
    expect(rows()).toEqual([]);
    await says('2 changes you made there were never sent.');
  });

  it('of another group opens nothing here', async () => {
    const app = await world.started();
    opened.put({ kind: 'group', id: G2, secret: SECRET });
    await render(OpenedGroup, { app, leave, g: G, hint: 'none' });
    await says("This group isn't on this phone.");
    expect(door.asked).toEqual([]);
  });

  it('of which only a part arrived says that the rest is missing', async () => {
    const app = await world.started();
    await render(OpenedGroup, { app, leave, g: G, hint: 'none' });
    await says("This group isn't on this phone.");
    expect(text()).toContain('its last part is missing');
    await expect.element(button('Paste a group link')).toBeVisible();
    expect(door.asked).toEqual([]);
  });
});

describe('an answer that was lost', () => {
  it('has the very same request go out again', async () => {
    let isLost = true;
    door.before = (r) => {
      if (r.path !== '/api/join' || !isLost) return null;
      isLost = false;
      door.let(r);
      return LOST;
    };
    const app = await world.started();
    await open(app);
    await typeName('Noor');
    await says('You may have joined already. Try again.');
    expect(app.asking).toBe(true);
    await button('Try again').click();
    await later(() => expect(rows()).toContain('Noor You'));
    expect(door.joins).toHaveLength(2);
    expect(door.joins[1]).toEqual(door.joins[0]);
    expect(names()).toEqual(['Bo', 'Kim', 'Noor']);
  });

  it('has another name looked at anew, and not tried again', async () => {
    let isLost = true;
    door.before = (r) => {
      if (r.path !== '/api/join' || !isLost) return null;
      isLost = false;
      // Somebody else comes in meanwhile, by the name that is typed next.
      world.server.addName(G, seat(5), 'Noor');
      return LOST;
    };
    await open(await world.started());
    await typeName('Nor');
    await says('You may have joined already. Try again.');
    await expect.element(button('Try again')).toBeVisible();
    await field().fill('Noor');
    await expect.element(button('Join')).toBeVisible();
    expect(button('Try again').query()).toBeNull();
    // What was said is of the other name, for which there is no such button any more.
    expect(text()).not.toContain('You may have joined already.');
    await button('Join').click();
    await asks("There's already a Noor on the list. Is that you?");
    expect(door.asked.map(({ path }) => path)).toEqual([
      '/api/join/peek',
      '/api/join',
      '/api/join/peek',
    ]);
  });

  it('leaves the question who is here to the server when the person goes away', async () => {
    door.before = (r) => (r.path === '/api/join' ? LOST : null);
    const app = await world.started();
    const { unmount } = await open(app);
    await pick('Kim');
    await press('Join as Kim');
    await asks('You may have joined already. Try again.');
    expect(app.asking).toBe(true);
    await unmount();
    await soon(() => expect(app.asking).toBe(false));
  });

  it('is not what a phone without a network has', async () => {
    const app = await world.started();
    await open(app);
    await pick('Kim');
    await world.network(false);
    await press('Join as Kim');
    await asks('You need a connection to join.');
    expect(door.joins).toEqual([]);
    expect(app.asking).toBe(false);
  });
});

describe('a group that was put away', () => {
  it('comes back only when the person says so', async () => {
    door.until = JANUARY;
    await open(await world.started());
    await says(
      'Book club was put away because nobody used it. You can bring it back until January 20, 2027.',
    );
    await pick('Kim');
    await asks('Bring back Book club and join as Kim?');
    expect(door.joins).toEqual([]);
    await press('Bring it back and join');
    await later(() => expect(rows()).toContain('Kim You'));
    expect(door.joins).toEqual([
      { group: G, secret: SECRET, seat: seat(3), restore: true, locale: 'en' },
    ]);
  });

  it('asks before a new name brings it back too', async () => {
    door.until = JANUARY;
    await open(await world.started());
    await typeName('Noor');
    await asks('Bring back Book club and join as Noor?');
    expect(door.joins).toEqual([]);
    await press('Bring it back and join');
    await later(() => expect(rows()).toContain('Noor You'));
  });

  it('is asked about too after "Yes, that\'s me"', async () => {
    door.until = JANUARY;
    await open(await world.started());
    await typeName('kim');
    await press("Yes, that's me");
    await asks('Bring back Book club and join as Kim?');
    expect(door.joins).toEqual([]);
  });

  it('is asked about anew when that happened while they looked', async () => {
    await open(await world.started());
    await pick('Kim');
    await asks('Join as Kim?');
    const before = sheet();
    door.until = JANUARY;
    await press('Join as Kim');
    await asks('Bring back Book club and join as Kim?');
    // Another sheet, which does not hear the second of two taps.
    expect(sheet()).not.toBe(before);
    expect(door.joins).toHaveLength(1);
    expect(door.joins[0]).not.toHaveProperty('restore');
    expect(door.until).toBe(JANUARY);
  });
});

describe('the focus', () => {
  it('goes to the name of the group when the names have come', async () => {
    let letGo = (): void => undefined;
    const waits = new Promise<void>((done) => (letGo = done));
    door.before = async (r) => {
      await waits;
      return door.let(r);
    };
    await open(await world.started());
    await says('Loading');
    // The router has put it there after a link was pasted.
    document.querySelector<HTMLElement>('main h1')?.focus();
    expect(document.activeElement?.textContent).toContain('Join a group');
    letGo();
    await soon(() => expect(rows()).toHaveLength(2));
    await soon(() => expect(document.activeElement).toBe(document.querySelector('main h1')));
  });

  it('goes to the field for a new name', async () => {
    await open(await world.started());
    await press("I'm not on the list");
    await soon(() => expect(document.activeElement).toBe(field().element()));
  });

  it('goes to the first name that was not there when all are shown', async () => {
    for (let n = 0; n < 20; n += 1) world.server.addName(G, seat(100 + n), `Person ${100 + n}`);
    await open(await world.started());
    await press('Show all 22 names');
    await soon(() => expect(rows()).toHaveLength(22));
    await soon(() => expect(document.activeElement?.textContent.trim()).toBe(rows()[12]));
  });
});

describe('a sign-up that waits on the phone', () => {
  const now = (): number => world.timers.clock.now();
  /** Opens the link on a phone with such a sign-up, and joins as Kim. */
  async function joinBeside(): Promise<{ app: App; unmount: () => Promise<void> }> {
    const app = await world.started();
    await app.signup.put({ startedAt: now() } as Parameters<typeof app.signup.put>[0]);
    expect(await app.signup.get(now())).not.toBeNull();
    const { unmount } = await open(app);
    await pick('Kim');
    await press('Join as Kim');
    return { app, unmount };
  }

  it('goes when somebody joins', async () => {
    const { app } = await joinBeside();
    await later(() => expect(rows()).toContain('Kim You'));
    await soon(async () => expect(await app.signup.get(now())).toBeNull());
  });

  it('goes too when the answer was lost, once a round says who is here', async () => {
    door.before = (r) => {
      if (r.path !== '/api/join') return null;
      door.let(r);
      return LOST;
    };
    const { app, unmount } = await joinBeside();
    await asks('You may have joined already. Try again.');
    expect(await app.signup.get(now())).not.toBeNull();
    await unmount();
    await later(() => expect(app.identity).not.toBeNull());
    await soon(async () => expect(await app.signup.get(now())).toBeNull());
  });

  it('stays when the join is refused', async () => {
    door.before = (r) => (r.path === '/api/join' ? refusal(409, 'busy') : null);
    const { app, unmount } = await joinBeside();
    await asks("That didn't go through. Try again in a moment.");
    await unmount();
    await world.quiet();
    expect(await app.signup.get(now())).not.toBeNull();
  });
});

describe('changes that a guest left on the phone', () => {
  it('wait for the name they were made under, and are sent with it', async () => {
    const app = await kept(CLEO, DARIO);
    await open(app);
    await soon(() =>
      expect(rows()).toEqual(['Kim You, last time 2 changes are waiting for this name.', 'Bo']),
    );
    await pick('Kim');
    await asks('2 changes are waiting for this name.');
    await press('Join as Kim');
    await later(() => expect(names()).toEqual(['Bo', 'Cleo', 'Dario', 'Kim']));
    await soon(() => expect(rows()).toHaveLength(6));
    expect(app.discarded).toBe(0);
  });

  it('are lost under another name only after the person has said so', async () => {
    const app = await kept(CLEO, DARIO);
    await open(app);
    await pick('Bo');
    await asks(
      '2 changes were made as Kim and never sent. They will be removed if you join as Bo.',
    );
    expect(door.joins).toEqual([]);
    expect(await queue(app)).toHaveLength(2);
    const kinds = [...(sheet()?.querySelectorAll<HTMLElement>('button[data-kind]') ?? [])];
    expect(kinds.map((each) => each.dataset['kind'])).toEqual(['main', 'quiet', 'danger']);
    await press('Join as Bo and remove them');
    await later(() => expect(rows()).toContain('Bo You'));
    expect(await queue(app)).toEqual([]);
    await world.quiet();
    expect(names()).toEqual(['Bo', 'Kim']);
    // They were asked, so nothing has to be told.
    expect(app.discarded).toBe(0);
  });

  it('are kept by the main way out of the question', async () => {
    const app = await kept(CLEO);
    await open(app);
    await pick('Bo');
    await press('Join as Kim');
    await later(() => expect(rows()).toContain('Kim You'));
    expect(door.joins.map((join) => join.seat)).toEqual([seat(3)]);
    await later(() => expect(names()).toContain('Cleo'));
  });

  it('are asked about before a new name is taken too', async () => {
    const app = await kept(CLEO);
    await open(app);
    await typeName('Noor');
    await asks('1 change was made as Kim and never sent. It will be removed if you join as Noor.');
    expect(door.joins).toEqual([]);
    await press('Join as Noor and remove it');
    await later(() => expect(rows()).toContain('Noor You'));
    expect(await queue(app)).toEqual([]);
  });

  it('are asked about too after "Yes, that\'s me" and after "No"', async () => {
    const app = await kept(CLEO);
    await open(app);
    await typeName('bo');
    await asks("There's already a Bo on the list. Is that you?");
    const first = sheet();
    await press("Yes, that's me");
    await asks('1 change was made as Kim and never sent.');
    expect(sheetText()).toContain('Join as Bo?');
    // A sheet of its own, which does not hear a second tap that was meant for the last one.
    expect(sheet()).not.toBe(first);
    await userEvent.keyboard('{Escape}');
    await soon(() => expect(sheet()).toBeNull());
    await typeName('bo');
    await press('No, add another bo');
    await asks('1 change was made as Kim and never sent.');
    expect(door.joins).toEqual([]);
    expect(await queue(app)).toEqual([CLEO.id]);
  });

  it('wait for a name only while they can still be sent', async () => {
    const app = await kept(CLEO, DARIO);
    const [item] = await app.store.outbox();
    if (item === undefined) throw new Error('there is no such item');
    await app.store.commit({ outboxPut: [{ ...item, reason: 'name_invalid' }] });
    await open(app);
    const row = "Kim You, last time 1 change is waiting for this name. 1 change couldn't be sent.";
    await soon(() => expect(rows()).toContain(row));
    await pick('Kim');
    await asks("1 change is waiting for this name. 1 change couldn't be sent.");
  });

  it('can be copied, by the names in them', async () => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await open(await kept(CLEO, DARIO));
    await pick('Bo');
    await press('Copy as text');
    await asks('Copied.');
    expect(copy.mock.calls).toEqual([['Book club, as Kim:\nNew person: Cleo\nNew person: Dario']]);
  });

  it('are copied with who paid, also when the name they were made under is gone', async () => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const app = await kept(addBill(1, [seat(4), seat(3)], { d: 'Lunch' }));
    const { unmount } = await open(app);
    await pick('Bo');
    await press('Copy as text');
    await asks('Copied.');
    await userEvent.keyboard('{Escape}');
    await soon(() => expect(sheet()).toBeNull());
    await unmount();
    world.server.enter(G, 'a:one', seat(3));
    await open(app);
    await says("made under isn't free anymore.");
    await button('Copy as text').click();
    await soon(() => expect(copy).toHaveBeenCalledTimes(2));
    expect(copy.mock.calls).toEqual([
      ['Book club, as Kim:\nNew bill: Lunch, $10.00, paid by Bo'],
      ['Book club:\nNew bill: Lunch, $10.00, paid by Bo'],
    ]);
  });

  it('stay when the join fails, or when its answer is lost', async () => {
    const answers: Answer[] = [refusal(409, 'busy'), LOST];
    door.before = (r) => (r.path === '/api/join' ? (answers.shift() ?? null) : null);
    const app = await kept(CLEO);
    await open(app);
    await pick('Bo');
    await press('Join as Bo and remove it');
    await asks("That didn't go through.");
    expect(await queue(app)).toHaveLength(1);
    await press('Join as Bo and remove it');
    // It names the button that is there.
    await asks('You may have joined already. To find out, tap "Join as Bo and remove it" again.');
    expect(await queue(app)).toHaveLength(1);
    await press('Join as Bo and remove it');
    await later(() => expect(rows()).toContain('Bo You'));
    expect(await queue(app)).toEqual([]);
  });

  it('cannot be sent when the name is not free any more, and can still be copied', async () => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    const app = await kept(CLEO);
    world.server.enter(G, 'a:one', seat(3));
    await open(app);
    await says(
      "The name your 1 unsent change was made under isn't free anymore. It can't be sent.",
    );
    await button('Copy as text').click();
    await says("That couldn't be copied. Hold the text to copy it.");
    expect(document.querySelector<HTMLElement>('.text')?.innerText).toBe(
      'Book club:\nNew person: Cleo',
    );
    expect(copy).toHaveBeenCalledOnce();
    await pick('Bo');
    await asks(
      "1 change on this phone was never sent, and can't be now. It will be removed if you join as Bo.",
    );
    const offered = [...(sheet()?.querySelectorAll('button[data-kind]') ?? [])];
    expect(offered.map((each) => each.textContent.trim())).toEqual([
      'Copy as text',
      'Join as Bo and remove it',
    ]);
    expect(button(/^Join as Kim/).query()).toBeNull();
  });

  it('are asked about again when there is more of them since', async () => {
    const app = await kept(CLEO);
    await open(app);
    await pick('Bo');
    await asks('1 change was made as Kim');
    const [item] = await app.store.outbox();
    if (item === undefined) throw new Error('there is no such item');
    const more = { ...item, id: DARIO.id, n: item.n + 1, op: DARIO };
    await app.store.commit({ outboxPut: [more] });
    await press('Join as Bo and remove it');
    await asks('2 changes were made as Kim');
    expect(door.joins).toEqual([]);
  });

  it('of another group are neither sent nor touched', async () => {
    addShared(world.server, G2);
    world.server.addName(G2, seat(5), 'Lee');
    const app = await kept(CLEO);
    await open(app, { g: G2 });
    await soon(() => expect(rows()).toEqual(['Lee']));
    await pick('Lee');
    await asks('Only pick a name');
    await press('Join as Lee');
    await later(() => expect(rows()).toContain('Lee You'));
    expect(await queue(app)).toEqual([CLEO.id]);
    expect(names()).toEqual(['Bo', 'Kim']);
  });

  it('are told without a name when the link opens nothing', async () => {
    await open(await kept(CLEO), { secret: OTHER });
    await says('1 change you made there was never sent. It is still on this phone.');
    expect(text()).not.toMatch(/Cleo|Kim|Book club/);
  });
});

describe('whoever is in the group already', () => {
  it('sees the group, and the link is done with', async () => {
    world.session = ANA;
    const app = await world.started();
    await open(app);
    await later(() => expect(rows()).toContain('Ana You'));
    await later(() => expect(opened.link).toBeNull());
    expect(door.asked).toEqual([]);
  });

  it.each([
    ['their session is over', null],
    ['somebody removed them', 'removed'],
    ['somebody claimed their name', 'claimed'],
  ] as const)('only as far as the phone knows picks a name again when %s', async (_, why) => {
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    world.session = GUEST;
    await world.stop(await world.started());
    await world.pass(60_000);
    if (why === null) world.session = null;
    else world.server.leave(G, `d:${GUEST.tag}`, why);
    // The app starts with the link, and shows the group until the first answer has come.
    let letGo = (): void => undefined;
    const waits = new Promise<void>((done) => (letGo = done));
    world.before = async () => {
      await waits;
      return null;
    };
    const app = world.tab();
    void app.start();
    await soon(() => expect(app.phase).toBe('ready'));
    await open(app);
    await soon(() => expect(rows()).toContain('Kim You'));
    letGo();
    await later(() => expect(rows()).toEqual(['Bo', 'Kim']));
    expect(text()).not.toMatch(/last part is missing|Open a new link/);
    expect(door.asked.map(({ path }) => path)).toEqual(['/api/join/peek']);
  });

  it('sees it with a newer link too, once the server has said that they are in', async () => {
    world.session = ANA;
    const app = await world.started();
    world.server.need(G).link = OTHER;
    await open(app, { secret: OTHER });
    // By the first round that may go, and not by the next one of the clock.
    await world.pass(5_000);
    await soon(() => expect(opened.link).toBeNull());
    expect(rows()).toContain('Ana You');
    expect(door.asked).toEqual([]);
  });

  it('joins anew with the new link when their place has ended with the old one', async () => {
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    world.session = GUEST;
    const app = await world.started();
    world.server.leave(G, `d:${GUEST.tag}`, 'link_reset');
    world.server.need(G).link = OTHER;
    await open(app, { secret: OTHER });
    await later(() => expect(rows()).toEqual(['Bo', 'Kim']));
    await pick('Bo');
    await press('Join as Bo');
    await later(() => expect(rows()).toContain('Bo You'));
    expect(app.identity?.tag).toBe(GUEST.tag);
  });

  it('is done with an old link too, of which the round has nothing new to say', async () => {
    world.session = ANA;
    const app = await world.started();
    await open(app, { secret: OTHER });
    await world.pass(5_000);
    await soon(() => expect(opened.link).toBeNull());
    expect(rows()).toContain('Ana You');
    expect(door.asked).toEqual([]);
  });

  it('keeps the link when the group has left the phone by the end of that round', async () => {
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    world.session = GUEST;
    const app = await world.started();
    let letGo = (): void => undefined;
    const waits = new Promise<null>((done) => (letGo = () => done(null)));
    world.before = () => waits;
    const { last } = app;
    await open(app);
    await later(() => expect(rows()).toContain('Kim You'));
    // The screen hears of it a moment later than the store.
    vi.spyOn(app.store, 'group').mockResolvedValue(null);
    letGo();
    await later(() => expect(app.last).not.toBe(last));
    await world.quiet();
    expect(opened.link?.secret).toBe(SECRET);
  });

  it('keeps the new link until a round has said whether they are in', async () => {
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    world.session = GUEST;
    const app = await world.started();
    world.server.leave(G, `d:${GUEST.tag}`, 'link_reset');
    world.server.need(G).link = OTHER;
    const { length } = world.requests;
    world.before = () => ({ kind: 'offline' });
    await open(app, { secret: OTHER });
    await world.pass(60_000);
    expect(world.requests.length).toBeGreaterThan(length);
    expect(opened.link?.secret).toBe(OTHER);
    world.before = () => null;
    await later(() => expect(rows()).toEqual(['Bo', 'Kim']));
  });

  it('is told of the name that their account has there', async () => {
    world.session = ANA;
    world.server.leave(G, `a:${ANA.account}`, 'removed');
    const app = await world.started();
    await open(app);
    await soon(() => expect(rows()).toContain('Kim'));
    expect(button(/Sign in/).query()).toBeNull();
    expect(text()).not.toContain('Have an account?');
    // Meanwhile somebody lets Ana in again, on her other phone.
    world.server.enter(G, `a:${ANA.account}`, seat(1));
    await pick('Kim');
    await press('Join as Kim');
    await says('You were in this group already, so you keep the name you had there.');
    await later(() => expect(text()).toContain("You're in this group as Ana."));
    expect(opened.link).toBeNull();
    await button('Go to the group').click();
    await later(() => expect(rows()).toContain('Ana You'));
  });

  it('is there in a second tab too, once they joined in the first', async () => {
    const first = await world.started();
    const second = await world.started();
    await open(first);
    await pick('Kim');
    await asks('Join as Kim?');
    const body = { group: G, secret: SECRET, seat: seat(4), locale: 'en' };
    const answer = await askInside(
      (ask) => second.enter(ask, []),
      () => call<JoinReply>('POST', '/api/join', body),
    );
    expect(answer).toMatchObject({ ok: true });
    await later(() => expect(rows()).toContain('Bo You'));
    expect(sheet()).toBeNull();
    // It goes with the round that says so.
    await later(() => expect(opened.link).toBeNull());
    expect(door.joins).toHaveLength(1);
  });

  it('is not asked who they are while the server may still say that they are in', async () => {
    world.session = ANA;
    await world.stop(await world.started());
    addShared(world.server, G2);
    let letGo = (): void => undefined;
    const waits = new Promise<void>((done) => (letGo = done));
    world.before = async () => {
      await waits;
      return null;
    };
    // Right after the last round the next one has to wait, and then nobody waits for it.
    await world.pass(5_000);
    const app = world.tab();
    void app.start();
    await soon(() => expect(app.phase).toBe('ready'));
    await open(app, { g: G2 });
    await says('Loading');
    await new Promise((done) => setTimeout(done, 200));
    expect(door.asked).toEqual([]);
    letGo();
    await later(() => expect(rows()).toContain('Ana You'));
    expect(door.asked).toEqual([]);
  });
});

describe('a phone', () => {
  it.each([
    ['safari', 'open it in Safari'],
    ['chrome', 'open it in Chrome'],
  ] as const)('inside another app gives the link to %s', async (hint, words) => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await open(await world.started(), { hint });
    await says(words);
    await button('Copy the link').click();
    await says('Copied. Now paste it in your browser.');
    expect(copy.mock.calls).toEqual([[`${__PK_CONFIG__.origin}/g/${G}#${SECRET}`]]);
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it('that does not let us copy shows the link when the person wants it', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    await open(await world.started(), { hint: 'safari' });
    await button('Copy the link').click();
    await says('Show the link below and copy it by hand.');
    expect(document.body.innerHTML).not.toContain(SECRET);
    await button('Show the link').click();
    await says(SECRET);
  });

  it('of Apple is told how the app gets to the Home Screen with this group', async () => {
    await open(await world.started(), { hint: 'ios' });
    await says('Install Pitchkin first, then open the link from the app.');
    await button('Show me how').click();
    await asks('paste the group link there');
  });

  it('of Apple hears nothing of that while somebody is in a group here', async () => {
    addShared(world.server, G2);
    world.session = ANA;
    world.server.leave(G, `a:${ANA.account}`, 'removed');
    const app = await world.started();
    await open(app, { hint: 'ios' });
    await soon(() => expect(rows()).toContain('Kim'));
    expect(text()).not.toContain('Home Screen');
  });

  it('that has the app hears nothing of that', async () => {
    await open(await world.started());
    await soon(() => expect(rows()).toHaveLength(2));
    expect(text()).not.toMatch(/Home Screen|another app/);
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
    door.until = JANUARY;
    const { container } = await open(await kept(CLEO, DARIO), { hint: 'safari' });
    await soon(() => expect(rows()).toHaveLength(2));
    await button("I'm not on the list").click();
    expectNoOverflow(container);
    expect(smallTargets(container)).toEqual([]);
    await expectNoAxe(container);
    await pick('Bo');
    await asks('They will be removed');
    expectNoOverflow(document.body);
    // A button lays its parts side by side: a name that is one of them would stand in a column of its own.
    for (const each of sheet()?.querySelectorAll('button') ?? [])
      expect([...each.childNodes].filter((part) => part.textContent?.trim())).toHaveLength(
        each.textContent?.trim() ? 1 : 0,
      );
    expect(smallTargets(document.body)).toEqual([]);
    await expectNoAxe(document.body);
  });
});

describe('what stands behind the screen', () => {
  /** Joining the group, with what the screen would give it. */
  async function joiningWith(more: Partial<JoiningPorts['app']> = {}, app?: App): Promise<Joining> {
    const from = app ?? (await world.started());
    const ports: JoiningPorts['app'] = {
      ...{
        phase: from.phase,
        pending: false,
        online: true,
        asking: false,
        store: from.store,
      },
      enter: (ask, ids) => from.enter(ask, ids),
      finishSignOut: () => from.finishSignOut(),
      askWho: () => from.askWho(),
      ...more,
    };
    return new Joining({
      ...{ app: ports, link: { kind: 'group', id: G, secret: SECRET } },
      ...{ clock: world.timers.clock, rng: systemRng, locale: () => 'de' },
    });
  }

  it('sends one request when it is told to twice at the same moment', async () => {
    const joining = await joiningWith();
    await joining.look();
    await joining.pick({ id: seat(4), name: 'Bo' });
    await Promise.all([joining.join(), joining.join()]);
    expect(door.joins).toHaveLength(1);
    // The language of whoever joins, for the notices that they get.
    expect(door.joins[0]).toMatchObject({ locale: 'de' });
    expect(joining).toMatchObject({ done: true, told: null, busy: false });
  });

  it('sends nothing for a screen that was left', async () => {
    const joining = await joiningWith();
    await joining.look();
    const typed = joining.type('Noor');
    joining.leave();
    await typed;
    expect(door.joins).toEqual([]);
    expect(joining.question).toBeNull();
  });

  it('knows of no changes while a sign-out still has to take them away', async () => {
    const app = await kept(CLEO);
    const open = await joiningWith({}, app);
    await open.look();
    expect(open.kept).toHaveLength(1);
    const pending = await joiningWith({ pending: true }, app);
    await pending.look();
    expect(pending.kept).toEqual([]);
  });

  it('puts the name of the newest changes first', async () => {
    const app = await kept(CLEO);
    const [item] = await app.store.outbox();
    if (item === undefined) throw new Error('there is no such item');
    const by = { ...item.by, seat: seat(4) };
    await app.store.commit({
      outboxPut: [{ ...item, id: DARIO.id, n: item.n + 1, op: DARIO, by }],
    });
    const joining = await joiningWith({}, app);
    await joining.look();
    expect(joining.kept.map((each) => each.seat)).toEqual([seat(4), seat(3)]);
  });

  it('says so when the group was busy and nothing else has changed', async () => {
    const joining = await joiningWith();
    await joining.look();
    door.before = ({ path }) => (path === '/api/join' ? refusal(409, 'conflict') : null);
    await joining.pick({ id: seat(4), name: 'Bo' });
    await joining.join();
    expect(joining.question?.choice.seat.name).toBe('Bo');
    expect(joining.told).toEqual({ why: 'busy' });
  });

  it('sends nothing before the last sign-out is over', async () => {
    const joining = await joiningWith({ finishSignOut: () => Promise.resolve(false) });
    await joining.look();
    await joining.pick({ id: seat(4), name: 'Bo' });
    await joining.join();
    expect(door.joins).toEqual([]);
    expect(joining.done).toBe(false);
    expect(joining.told).not.toBeNull();
  });

  it('tells a guest nothing of a place that they had already', async () => {
    const joining = await joiningWith();
    await joining.look();
    door.before = ({ path }) =>
      path === '/api/join' ? { json: { group: G, seat: seat(3), me: GUEST } } : null;
    await joining.pick({ id: seat(4), name: 'Bo' });
    await joining.join();
    expect(joining).toMatchObject({ done: true, ownSeat: null });
  });
});
