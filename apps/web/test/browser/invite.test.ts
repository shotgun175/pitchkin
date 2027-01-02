import type { SignupReply } from '@pitchkin/engine';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../src/lib/app/app.svelte';
import type { InstallHint } from '../../src/lib/app/install.svelte';
import { Leave, type Go } from '../../src/lib/app/leave.svelte';
import { opened, type Link } from '../../src/lib/app/links';
import { isHeld as isLocked } from '../../src/lib/app/lock';
import { isHeld } from '../../src/lib/app/update.svelte';
import { CODES_LOCK } from '../../src/lib/auth/codes';
import { firebaseClient } from '../../src/lib/auth/firebase';
import { endPasskeys } from '../../src/lib/auth/passkey';
import type { SignupState, UnseenCodes } from '../../src/lib/db/settings';
import Invite from '../../src/lib/ui/Invite.svelte';
import { CONFIG, FakeGoogle, refuse } from '../node/auth/google';
import { FakeWeb, type Answer } from '../node/auth/web';
import { addSeat, G, seat, uuid } from '../node/sync/helpers/make';
import { ANA } from '../node/sync/helpers/phone';
import { GUEST, signedIn, World } from './app/tab';
import { closes, MadePrompts, OPTIONS, PASSKEY } from './prompts';
import { expectNoAxe } from './ui/axe';
import { expectNoOverflow, find, resetPage, smallTargets, THEMES, useTheme } from './ui/look';

const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'B'.repeat(22);
const SECRET = 's'.repeat(43);
const EMAIL = 'lee@example.com';
const PASSWORD = 'four words nobody knows';
const CODES = Array.from({ length: 10 }, (_, i) => `ABCD-EFGH-JKMN-PQR${i}`);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** For how long a sheet does not listen. */
const DEAF = 450;
const AGAIN = "That didn't go through. Try again in a moment.";
const LOST = new TypeError('failed');
const problem = (status: number, code: string, more: object = {}): Answer => ({
  status,
  json: { code, ...more },
});
const BUSY = problem(409, 'busy');
/** The account that the server makes. */
const MINE = { id: ANA.account ?? '', name: 'Lee' };

let world: World;
let web: FakeWeb;
let google: FakeGoogle;
let prompts: MadePrompts;
let app: App;
let go: Mock<Go>;
/** What the server says to the next checks of the invite, which is good when there is nothing here. */
let checks: Answer[];
/** What it says to the next requests for an account, which it makes when there is nothing here. */
let says: Answer[];

vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  world = new World();
  world.session = null;
  google = new FakeGoogle();
  checks = [];
  says = [];
  web = new FakeWeb().install();
  web.answer = (r) => google.answer(r) ?? ours(r.url);
  prompts = new MadePrompts();
  go = vi.fn<Go>();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  endPasskeys();
  opened.clear();
  resetPage();
  await world.end();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  MadePrompts.end();
});

function ours(url: string): Answer {
  if (url === '/api/invites/check') return checks.shift() ?? { json: { state: 'valid' } };
  if (url === '/api/auth/pwned-range') return { json: { range: '' } };
  if (url === '/api/auth/reset') return { json: {} };
  if (url.endsWith('/passkey/options')) return { json: { options: OPTIONS } };
  if (!/\/(signup|verify)$/.test(url)) return new Error('nobody_answers');
  const next = says.shift();
  if (next !== undefined) return next;
  world.session = ANA;
  return { json: { ...signedIn(ANA), account: MINE, codes: CODES } satisfies SignupReply };
}
const sentTo = (end: string): string[] =>
  web.sent.filter(({ url }) => (url.split('?')[0] ?? '').endsWith(end)).map(({ body }) => body);
/** Holds back the answers to the requests that a test picks, until it lets them go. */
function holds(isIt: (url: string) => boolean): () => void {
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((done) => (letGo = done));
  const { answer } = web;
  web.answer = async (r) => {
    const given = await answer(r);
    if (isIt(r.url)) await held;
    return given;
  };
  return letGo;
}
/** The requests that could make an account. */
const entries = (): string[] => [...sentTo('/api/auth/signup'), ...sentTo('/passkey/verify')];

const linkOf = (id = ID): Link => ({ kind: 'invite', id, secret: SECRET });
/** Opens the link of an invite on the phone of the world. */
async function show(link: Link | null = linkOf(), id = link?.id ?? ID): Promise<Shown> {
  app = await world.started();
  return screen(link, id);
}
type Shown = Awaited<ReturnType<typeof render<typeof Invite>>>;
function screen(
  link: Link | null = linkOf(),
  id = link?.id ?? ID,
  hint: InstallHint = 'none',
): Promise<Shown> {
  if (link !== null) opened.put(link);
  const leave = new Leave();
  leave.start(go);
  leave.arrived();
  return render(Invite, {
    app,
    leave,
    id,
    hint,
    ports: { firebase: firebaseClient(CONFIG, web.fetch), clock: world.timers.clock },
  });
}
const button = (name: string) => page.getByRole('button', { name, exact: true });
const heading = (name: string) => page.getByRole('heading', { level: 1, name });
const field = (name: string) => page.getByRole('textbox', { name });
const says_ = (text: string | RegExp) => page.getByText(text);
const inputOf = (one: ReturnType<typeof field>): HTMLInputElement =>
  one.element() as HTMLInputElement;
const newPassword = (): HTMLInputElement =>
  find<HTMLInputElement>(document.body, 'input[autocomplete="new-password"]');
const oldPassword = (): HTMLInputElement =>
  find<HTMLInputElement>(document.body, 'input[autocomplete="current-password"]');
/** WebKit on Windows takes 0.1 seconds for each look at the store. */
const soon = (is: () => void): Promise<void> => vi.waitFor(is, { timeout: 10_000 });
const pause = (ms = DEAF): Promise<void> => new Promise((done) => setTimeout(done, ms));
const form = async (): Promise<void> => {
  await expect.element(heading("You're invited to Pitchkin")).toBeVisible();
};
const codesShow = async (): Promise<void> => {
  await soon(() => expect(document.querySelectorAll('ol li')).toHaveLength(10));
  await expect.element(heading('Save your recovery codes')).toHaveFocus();
};
const save = async (): Promise<void> => {
  await page.getByRole('switch', { name: 'I saved them' }).click();
  await button('Done').click();
};
const hasGone = (path = '/'): Promise<void> =>
  soon(() => expect(go.mock.calls).toEqual([[path, true]]));
const unseen = async (): Promise<UnseenCodes[]> => (await app.settings.all()).codesUnseen;
const stored = (): Promise<SignupState | null> => app.signup.peek(world.timers.clock.now());

/** Fills in the form for an email and a password, and sends it. */
async function sends(password = PASSWORD, email = EMAIL, name = 'Lee'): Promise<void> {
  await field('Your name').fill(name);
  await field('Email').fill(email);
  await userEvent.fill(newPassword(), password);
  await button('Create account').click();
}
/** Goes as far as the email, which nobody has confirmed yet. */
async function mailed(): Promise<void> {
  await show();
  await button('Use an email and password instead').click();
  await sends();
  await expect.element(heading('Check your email')).toHaveFocus();
}
/** Closes the page and opens it again without the link. */
async function reopened({ unmount }: { unmount: () => unknown }): Promise<Shown> {
  await unmount();
  await world.stop(app);
  opened.clear();
  app = await world.started();
  return screen(null);
}

describe('the invite', () => {
  it('is looked at with its secret in the body, and then there is the form', async () => {
    await show();
    await form();
    expect(sentTo('/api/invites/check')).toEqual([JSON.stringify({ id: ID, secret: SECRET })]);
    expect(web.sent.map(({ url }) => url).join()).not.toContain(SECRET);
    expect(document.documentElement.outerHTML).not.toContain(SECRET);
    // A page that loads again gets it back.
    expect(opened.link).toEqual(linkOf());
    const names = [...document.querySelectorAll('main a, main button')].map(
      (each) => each.getAttribute('aria-label') ?? each.textContent.trim(),
    );
    expect(names).toEqual([
      ...['Back', 'Create a passkey', 'Use an email and password instead'],
      'I have an account already',
    ]);
  });

  it.each([
    ['expired', 'This invite is too old', 'Ask for a new invite.'],
    ['revoked', 'This invite was taken back', 'Ask for a new invite.'],
    ['used', 'This invite is used', 'If you finished signing up already, sign in instead.'],
  ])('says so when it is %s', async (state, title, words) => {
    checks = [{ json: { state } }];
    await show();
    await expect.element(heading(title)).toBeVisible();
    await expect.element(says_(words)).toBeVisible();
    // Nothing keeps the page from loading a new version.
    expect(opened.link).toBeNull();
    expect(document.querySelector('main form')).toBeNull();
    if (state !== 'used') {
      await expect.element(button('Sign in')).not.toBeInTheDocument();
      return;
    }
    await button('Sign in').click();
    await hasGone('/signin');
  });

  it('says so when the server does not know it', async () => {
    checks = [problem(403, 'invite_invalid')];
    await show();
    await expect.element(heading("This invite link isn't valid")).toBeVisible();
    await expect.element(button('Paste the invite link')).toBeVisible();
    expect(opened.link).toBeNull();
  });

  it.each(['passkey', 'password'] as const)(
    'leads to the sign-in when an earlier answer with a %s was lost',
    async (by) => {
      app = await world.started();
      const at = world.timers.clock.now();
      const note = { by, invite: ID, key: 'some', account: null, at };
      await app.settings.set({ codesUnseen: [note] });
      checks = [{ json: { state: 'used' } }];
      await screen();
      await expect.element(heading('Sign in to go on')).toBeVisible();
      const how =
        by === 'passkey' ? 'the passkey you just made' : 'the email and password you used';
      await expect.element(says_(new RegExp(`^Your account may be ready.*${how}`))).toBeVisible();
      await button('Sign in').click();
      await hasGone('/signin');
    },
  );

  it('can be looked at again when nobody answered', async () => {
    checks = [problem(503, 'maintenance')];
    await show();
    await expect.element(heading("We can't check your invite")).toBeVisible();
    await expect.element(says_("Pitchkin can't answer right now. Try again later.")).toBeVisible();
    await world.network(false);
    await button('Try again').click();
    await expect.element(says_(/^Pitchkin can't be reached/)).toBeVisible();
    expect(sentTo('/api/invites/check')).toHaveLength(1);
    await world.network(true);
    await button('Try again').click();
    await form();
  });

  it.each([
    ['no link', null, ID],
    ['the link of a group', { kind: 'group', id: G, secret: 'k'.repeat(22) } as Link, ID],
    ['a link that was cut off', null, 'AAAA'],
  ])('is asked for when the page has %s', async (_what, link, id) => {
    await show(link, id);
    await expect.element(heading('Open the invite link again')).toBeVisible();
    await expect.element(button('Paste the invite link')).toBeVisible();
    expect(web.sent).toEqual([]);
    // It comes in the same tab, and the screen is the same one.
    opened.put(linkOf(id));
    await form();
  });

  it('does nothing for somebody with an account, and says who that is', async () => {
    world.session = ANA;
    await show();
    await expect.element(heading("You're already signed in")).toBeVisible();
    await expect.element(says_(/^You're signed in as .+\. To make another account/)).toBeVisible();
    expect(web.sent).toEqual([]);
    await button('Go to your groups').click();
    await hasGone();
  });

  it('says that without a name as long as the phone does not know it', async () => {
    world.session = ANA;
    app = await world.started();
    vi.spyOn(app, 'profile', 'get').mockReturnValue(null);
    await screen();
    await expect.element(heading("You're already signed in")).toBeVisible();
    await expect.element(says_('To make another account, sign out first.')).toBeVisible();
    expect(document.body.textContent).not.toContain('signed in as');
  });

  it('tells a guest who is here that the groups stay, and nobody else', async () => {
    world.session = GUEST;
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    const { unmount } = await show();
    await expect.element(says_('The groups on this phone stay.')).toBeVisible();
    await unmount();
    await world.end();
    world = new World();
    world.session = null;
    await show();
    await form();
    await expect.element(says_('The groups on this phone stay.')).not.toBeInTheDocument();
  });

  it('leaves the focus on the page when the button for the other form goes', async () => {
    await show();
    await form();
    for (const name of ['Use an email and password instead', 'Use a passkey instead']) {
      await button(name).click();
      await expect.element(button(name)).not.toBeInTheDocument();
      await expect.element(heading("You're invited to Pitchkin")).toHaveFocus();
    }
  });

  it.each([
    ['safari', 'open it in Safari'],
    ['chrome', 'open it in Chrome'],
  ] as const)(
    'is copied for %s inside another app, where a passkey may fail',
    async (hint, words) => {
      const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
      app = await world.started();
      await screen(linkOf(), ID, hint);
      await form();
      await expect.element(says_(words)).toBeVisible();
      await button('Copy the link').click();
      await expect.element(says_('Copied. Now paste it in your browser.')).toBeVisible();
      expect(copy.mock.calls).toEqual([[`${__PK_CONFIG__.origin}/i/${ID}#${SECRET}`]]);
      expect(document.body.innerHTML).not.toContain(SECRET);
      copy.mockRejectedValue(new Error('no'));
      await button('Copy the link').click();
      await button('Show the link').click();
      await expect.element(says_(SECRET)).toBeVisible();
    },
  );

  it('has no word of another app in a browser', async () => {
    await show();
    await form();
    await expect.element(button('Copy the link')).not.toBeInTheDocument();
  });

  it('is gone from memory when the screen is left, unless another link came', async () => {
    const { unmount } = await show();
    await form();
    await unmount();
    expect(opened.link).toBeNull();
    const second = await screen();
    await form();
    const group: Link = { kind: 'group', id: G, secret: 'k'.repeat(22) };
    opened.put(group);
    await second.unmount();
    expect(opened.link).toEqual(group);
  });

  it.each(['form', 'password', 'verify', 'again', 'dead', 'none', 'signin', 'here'])(
    'can be used by everybody: %s',
    async (step) => {
      if (step === 'dead' || step === 'signin') checks = [{ json: { state: 'used' } }];
      if (step === 'here') world.session = ANA;
      app = await world.started();
      if (step === 'signin') {
        const at = world.timers.clock.now();
        const note = { by: 'passkey', invite: ID, key: 'some', account: null, at } as const;
        await app.settings.set({ codesUnseen: [note] });
      }
      let shown = await screen(step === 'none' ? null : linkOf());
      if (['password', 'verify', 'again'].includes(step)) {
        await button('Use an email and password instead').click();
        if (step === 'password') await button('Create account').click();
        else {
          await sends();
          await expect.element(heading('Check your email')).toBeVisible();
          if (step === 'again') shown = await reopened(shown);
        }
      }
      await soon(() => expect(document.querySelector('main h1')).not.toBeNull());
      for (const theme of THEMES) {
        useTheme(theme);
        await expectNoAxe(shown.container);
      }
      expect(smallTargets(shown.container)).toEqual([]);
      document.documentElement.style.fontSize = '200%';
      expectNoOverflow(shown.container);
    },
  );
});

describe('a sign-up with a passkey', () => {
  it('shows the codes, and lets go of everything once they are saved', async () => {
    app = await world.started();
    const waiting: SignupState = {
      ...{ invite: { id: 'B'.repeat(22), secret: SECRET }, name: 'Lee', email: EMAIL },
      ...{ uid: 'uid-1', step: 'verify', made: true, sent: false },
      startedAt: world.timers.clock.now(),
    };
    await app.signup.put(waiting);
    await screen();
    await field('Your name').fill('  Lee ');
    await button('Create a passkey').click();
    await codesShow();
    expect(JSON.parse(entries()[0] ?? '')).toMatchObject({
      ...{ purpose: 'signup', displayName: 'Lee', invite: { id: ID, secret: SECRET } },
    });
    expect(app).toMatchObject({ phase: 'ready', identity: ANA });
    expect(opened.link).toBeNull();
    // Nobody needs the other sign-up now.
    await vi.waitFor(async () => expect(await stored()).toBeNull());
    // Until the person is done with them, the page stays, no other tab speaks of them, and the note is there.
    expect(isHeld('codes')).toBe(true);
    expect(await isLocked(CODES_LOCK)).toBe(true);
    expect(await unseen()).toMatchObject([{ by: 'passkey', invite: ID }]);
    expect(go).not.toHaveBeenCalled();
    expect(find<HTMLInputElement>(document.body, 'input[autocomplete="username"]').value).toBe(
      'Recovery codes (Lee)',
    );
    await save();
    await hasGone();
    expect(isHeld('codes')).toBe(false);
    expect(await isLocked(CODES_LOCK)).toBe(false);
    expect(await unseen()).toEqual([]);
    expect(document.body.innerHTML).not.toContain(CODES[0]);
  });

  it('waits for nothing on the phone between the tap and the prompt', async () => {
    await show();
    await field('Your name').fill('Lee');
    await world.quiet();
    const read = vi.spyOn(app.store, 'read');
    let reads = -1;
    prompts.answers = [
      () => {
        reads = read.mock.calls.length;
        return PASSKEY;
      },
    ];
    await button('Create a passkey').click();
    await codesShow();
    expect(reads).toBe(0);
  });

  it('needs a name, says so at the field, and asks nobody before', async () => {
    await show();
    await button('Create a passkey').click();
    await expect.element(says_('Type your name.')).toBeVisible();
    await expect.element(field('Your name')).toHaveFocus();
    await field('Your name').fill('x'.repeat(500));
    await button('Create a passkey').click();
    await expect.element(says_(/^That name can't be used/)).toBeVisible();
    // In the other form nobody has sent anything yet.
    await button('Use an email and password instead').click();
    expect(document.querySelector('[aria-invalid]')).toBeNull();
    expect(prompts.count).toBe(0);
    expect(sentTo('/passkey/options')).toEqual([]);
  });

  it('says nothing when the person closes the prompt, and keeps the page while it goes on', async () => {
    let held: boolean | null = null;
    prompts.answers = [closes, () => PASSKEY];
    await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await soon(() => expect(button('Create a passkey').element().ariaBusy).toBeNull());
    expect(document.querySelector('.banner')).toBeNull();
    expect(entries()).toEqual([]);
    expect(await unseen()).toEqual([]);
    const { answer } = web;
    web.answer = (r) => {
      if (r.url.endsWith('/verify')) held = isHeld('codes');
      return answer(r);
    };
    await button('Create a passkey').click();
    await codesShow();
    // Whatever goes wrong from there on, the codes would be lost with the page.
    expect(held).toBe(true);
  });

  it.each([
    ['busy', 409],
    ['upstream_unavailable', 503],
  ])('can be tried again after %s, with what was typed', async (code, status) => {
    says = [problem(status, code)];
    await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await expect.element(says_(AGAIN)).toBeVisible();
    await expect.element(field('Your name')).toHaveValue('Lee');
    await soon(() => expect(isHeld('codes')).toBe(false));
    expect(await isLocked(CODES_LOCK)).toBe(false);
    let stays = false;
    prompts.answers = [
      () => {
        stays = isHeld('session');
        return PASSKEY;
      },
    ];
    await button('Try again').click();
    await codesShow();
    // This button sends no form, which would hold the page.
    expect(stays).toBe(true);
  });

  it('starts over by itself when the prompt was open for too long, but once', async () => {
    says = [problem(401, 'challenge_invalid')];
    const { unmount } = await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await codesShow();
    expect(prompts.count).toBe(2);
    await unmount();
    await world.end();
    world = new World();
    world.session = null;
    says = [problem(401, 'challenge_invalid')];
    prompts.answers = [() => PASSKEY, closes, () => PASSKEY];
    await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await expect.element(says_('That took too long. Try again.')).toBeVisible();
    expect(prompts.count).toBe(4);
    await button('Try again').click();
    await codesShow();
  });

  it('leads to the sign-in when the answer was lost', async () => {
    says = [LOST];
    await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await expect.element(heading('Sign in to go on')).toHaveFocus();
    await expect
      .element(says_('Your account may be ready. Sign in with the passkey you just made.'))
      .toBeVisible();
    expect(isHeld('codes')).toBe(false);
    expect(await unseen()).toMatchObject([{ by: 'passkey', invite: ID }]);
    // Who cannot sign in finds out what the invite is worth.
    checks = [{ json: { state: 'valid' } }];
    await button('Check the invite again').click();
    await form();
  });

  /** The server refuses the invite before there is a passkey. */
  function refusesOptions(): void {
    const { answer } = web;
    web.answer = (r) => (r.url.endsWith('/options') ? problem(403, 'invite_invalid') : answer(r));
  }

  it('says what has become of an invite that was good a moment ago', async () => {
    await show();
    await field('Your name').fill('Lee');
    refusesOptions();
    checks = [{ json: { state: 'revoked' } }];
    await button('Create a passkey').click();
    await expect.element(heading('This invite was taken back')).toBeVisible();
  });

  it('says so too when nobody knows why', async () => {
    await show();
    await field('Your name').fill('Lee');
    refusesOptions();
    await button('Create a passkey').click();
    await expect.element(says_(/^This invite link isn't valid anymore/)).toBeVisible();
    await expect.element(field('Your name')).toHaveValue('Lee');
  });

  it('tells of an invite for a name in a group that it is not ready yet', async () => {
    await show();
    await field('Your name').fill('Lee');
    says = [problem(422, 'rejected', { details: { reason: 'kind_not_supported' } })];
    await button('Create a passkey').click();
    await expect.element(says_(/^This invite is for a name in a group/)).toBeVisible();
  });

  it('is the only way for the link of the owner', async () => {
    await show(linkOf('owner'));
    await expect.element(says_(/It works with a passkey only\.$/)).toBeVisible();
    await expect.element(button('Use an email and password instead')).not.toBeInTheDocument();
    vi.stubGlobal('PublicKeyCredential', undefined);
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await expect.element(says_(/Open the link on another phone or computer\.$/)).toBeVisible();
  });

  it('is sent once, however often somebody taps, and turns the other ways off meanwhile', async () => {
    let end: (key: unknown) => void = () => undefined;
    prompts.answers = [() => new Promise((done) => (end = done))];
    await show();
    await field('Your name').fill('Lee');
    const send = button('Create a passkey').element() as HTMLElement;
    send.click();
    send.click();
    await soon(() => expect(prompts.count).toBe(1));
    for (const other of ['Use an email and password instead', 'I have an account already'])
      await expect.element(button(other)).toBeDisabled();
    end(PASSKEY);
    await codesShow();
    expect(entries()).toHaveLength(1);
  });

  it('says so when the phone is signed in to another account by now', async () => {
    await show();
    await field('Your name').fill('Lee');
    says = [problem(409, 'already_signed_in')];
    const syncs = vi.spyOn(app, 'syncNow');
    // The app has not heard of it yet.
    world.session = ANA;
    world.timers.clock.advance(MINUTE);
    await button('Create a passkey').click();
    await expect.element(heading('This phone is signed in to another account')).toHaveFocus();
    await expect
      .element(says_(/^You are not signed in\. .* sign out there, and open your invite again\.$/))
      .toBeVisible();
    // The app looks who that is, and the words stay all the same.
    expect(syncs).toHaveBeenCalledWith('open');
    await soon(() => expect(app.identity).toEqual(ANA));
    await pause();
    await expect.element(heading('This phone is signed in to another account')).toBeVisible();
    expect(app.lostCodes).toBe(0);
    await button('Go to that account').click();
    await hasGone('/you');
  });

  it('opens no second prompt once the person has left', async () => {
    says = [problem(401, 'challenge_invalid')];
    const { unmount } = await show();
    await field('Your name').fill('Lee');
    const letGo = holds((url) => url.endsWith('/passkey/verify'));
    await button('Create a passkey').click();
    await soon(() => expect(entries()).toHaveLength(1));
    await unmount();
    letGo();
    await pause(300);
    expect(prompts.count).toBe(1);
  });

  it('closes the prompt when the person leaves', async () => {
    const signals: AbortSignal[] = [];
    prompts.answers = [
      (signal) => {
        signals.push(signal);
        return new Promise(() => undefined);
      },
    ];
    const { unmount } = await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await soon(() => expect(signals).toHaveLength(1));
    expect(signals[0]?.aborted).toBe(false);
    await unmount();
    expect(signals[0]?.aborted).toBe(true);
  });

  it('has the app ask who is here when the person leaves after an answer that was lost', async () => {
    const { unmount } = await show();
    await button('Use an email and password instead').click();
    await sends();
    await expect.element(heading('Check your email')).toBeVisible();
    google.confirm(EMAIL);
    says = [LOST];
    await button('I tapped the link').click();
    // The same request can still be sent again from here.
    await expect.element(button('Try again')).toBeVisible();
    expect(app.asking).toBe(true);
    await unmount();
    expect(app.asking).toBe(false);
  });

  it('goes on to the group whose link came during the request', async () => {
    const group: Link = { kind: 'group', id: G, secret: 'k'.repeat(22) };
    let picks: (key: unknown) => void = () => undefined;
    prompts.answers = [() => new Promise((done) => (picks = done))];
    await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await soon(() => expect(prompts.count).toBe(1));
    opened.put(group);
    picks(PASSKEY);
    await codesShow();
    await save();
    await hasGone(`/g/${G}`);
    expect(opened.link).toEqual(group);
  });
});

describe('a sign-up with an email and a password', () => {
  it('goes from the form to the email and to the codes', async () => {
    await mailed();
    await expect.element(says_(/^We sent a link to/)).toHaveTextContent(EMAIL);
    await expect.element(says_(/firebaseapp\.com\.$/)).toBeVisible();
    expect(google.mails).toHaveLength(1);
    // The phone has it now; a link that is open would keep updates away.
    expect(opened.link).toBeNull();
    expect(isHeld('signup')).toBe(true);
    expect(await stored()).toMatchObject({ name: 'Lee', email: EMAIL, invite: { id: ID } });
    expect(document.body.innerHTML).not.toContain(PASSWORD);
    await button('I tapped the link').click();
    await expect.element(says_(/^Not confirmed yet/)).toBeVisible();
    google.confirm(EMAIL);
    await button('I tapped the link').click();
    await codesShow();
    expect(isHeld('signup')).toBe(false);
    expect(await unseen()).toMatchObject([{ by: 'password', invite: ID }]);
    await save();
    await hasGone();
    expect(await unseen()).toEqual([]);
    expect(await stored()).toBeNull();
  });

  it('says at each field what is missing, gives it the focus, and sends nothing', async () => {
    await show();
    await button('Use an email and password instead').click();
    web.sent.length = 0;
    await button('Create account').click();
    for (const words of ['Type your name.', 'Type your email.', 'Type your password.'])
      await expect.element(says_(words)).toBeVisible();
    await expect.element(field('Your name')).toHaveFocus();
    await sends('fourteen chars', 'lee@');
    await expect.element(says_(/^That password is too short/)).toBeVisible();
    await expect.element(says_(/^That doesn't look like an email address/)).toBeVisible();
    await expect.element(says_('Type your name.')).not.toBeInTheDocument();
    await expect.element(field('Email')).toHaveFocus();
    expect(newPassword().value).toBe('fourteen chars');
    expect(web.sent).toEqual([]);
  });

  it('takes no password that has leaked, and keeps what was typed', async () => {
    const sum = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(PASSWORD));
    const hex = [...new Uint8Array(sum)].map((each) => each.toString(16).padStart(2, '0')).join('');
    const { answer } = web;
    web.answer = (r) =>
      r.url.endsWith('pwned-range')
        ? { json: { range: `${hex.slice(5).toUpperCase()}:3` } }
        : answer(r);
    await show();
    await button('Use an email and password instead').click();
    await sends();
    await expect
      .element(says_('This password has shown up in a data breach. Pick another.'))
      .toBeVisible();
    await soon(() => expect(document.activeElement).toBe(newPassword()));
    expect(newPassword().value).toBe(PASSWORD);
    expect(google.users.size).toBe(0);
    // It stands at the field, and nowhere else.
    expect(document.querySelector('.banner')).toBeNull();
  });

  it('goes from field to field with the last key of the keyboard, and sends only at the end', async () => {
    await show();
    await button('Use an email and password instead').click();
    const keys: string[] = [];
    for (const [name, text] of [
      ['Your name', 'Lee'],
      ['Email', EMAIL],
      ['Password', PASSWORD],
    ] as const) {
      const input = field(name).element() as HTMLInputElement;
      if (keys.length === 0) input.focus();
      expect(document.activeElement).toBe(input);
      keys.push(input.enterKeyHint || (input.getAttribute('enterkeyhint') ?? ''));
      expect(google.mails).toEqual([]);
      await userEvent.keyboard(`${text}{Enter}`);
      expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
    }
    expect(keys).toEqual(['next', 'next', 'go']);
    await expect.element(heading('Check your email')).toBeVisible();
    expect(google.mails).toHaveLength(1);
  });

  it('leads to a new password when the email has a login with another one', async () => {
    google.add(EMAIL, 'some other password', true);
    await show();
    await button('Use an email and password instead').click();
    await expect.element(button('Reset the password')).not.toBeInTheDocument();
    await sends();
    await expect.element(says_(/^That email already has a login/)).toBeVisible();
    expect(newPassword().value).toBe(PASSWORD);
    await button('Reset the password').click();
    await expect.element(heading('Reset the password')).toHaveFocus();
    await expect.element(field('Email')).toHaveValue(EMAIL);
    await button('Send the link').click();
    await expect.element(heading('Check your email')).toHaveFocus();
    expect(JSON.parse(sentTo('/api/auth/reset')[0] ?? '')).toMatchObject({ email: EMAIL });
    await button('Back to the sign-up').click();
    await expect.element(field('Your name')).toHaveValue('Lee');
    await expect.element(says_(/^That email already has a login/)).not.toBeInTheDocument();
  });

  it('can be tried again when nobody answered, with what was typed', async () => {
    google.instead = { signUp: LOST };
    await show();
    await button('Use an email and password instead').click();
    await sends();
    await expect.element(says_(/^Pitchkin can't be reached/)).toBeVisible();
    expect(newPassword().value).toBe(PASSWORD);
    google.instead = {};
    await button('Try again').click();
    await expect.element(heading('Check your email')).toBeVisible();
  });

  it('says that the email did not go, and sends it on a tap', async () => {
    google.instead = { sendOobCode: refuse('QUOTA_EXCEEDED') };
    await mailed();
    await expect.element(says_(/isn't sent yet\.$/)).toHaveTextContent(EMAIL);
    await expect.element(says_(/^Sign-up emails are paused for today/)).toBeVisible();
    await expect.element(says_(/^We sent/)).not.toBeInTheDocument();
    google.instead = {};
    await button('Send it again').click();
    await expect.element(says_(/^We sent a link to/)).toBeVisible();
    expect(google.mails).toHaveLength(1);
  });

  it('sends the email again, but not within a minute, and says how long that is', async () => {
    await mailed();
    world.timers.clock.advance(20_000);
    await button('Send it again').click();
    await expect.element(says_('You can ask for another email in 40 seconds.')).toBeVisible();
    expect(google.mails).toHaveLength(1);
    world.timers.clock.advance(40_000);
    await button('Send it again').click();
    await expect.element(says_('We sent it again.')).toBeVisible();
    expect(google.mails).toHaveLength(2);
    await button('I tapped the link').click();
    await expect.element(says_(/^Not confirmed yet/)).toBeVisible();
    await expect.element(says_('We sent it again.')).not.toBeInTheDocument();
  });

  it('looks by itself when the person comes back, and says nothing as long as nothing changed', async () => {
    await mailed();
    const looks = (): number => web.sent.filter(({ url }) => url.includes('/token')).length;
    const seen = (): boolean => document.dispatchEvent(new Event('visibilitychange'));
    seen();
    await soon(() => expect(looks()).toBe(1));
    await pause(300);
    expect(document.querySelector('.banner')).toBeNull();
    google.confirm(EMAIL);
    seen();
    await codesShow();
    await expect.element(says_(/too late to cancel/)).not.toBeInTheDocument();
  });

  it('does not look beside a try, whose codes a second answer would take from the screen', async () => {
    await mailed();
    google.confirm(EMAIL);
    let goOn: () => void = () => undefined;
    const waits = new Promise<void>((done) => (goOn = done));
    const { answer } = web;
    web.answer = async (r) => {
      const first = await answer(r);
      if (r.url.endsWith('/api/auth/signup') && entries().length === 1) await waits;
      return first;
    };
    await button('I tapped the link').click();
    await soon(() => expect(entries()).toHaveLength(1));
    says = [problem(409, 'conflict')];
    document.dispatchEvent(new Event('visibilitychange'));
    await pause(500);
    expect(entries()).toHaveLength(1);
    goOn();
    await codesShow();
  });

  it('answers a tap that comes while it looks by itself, and every tap after that', async () => {
    await mailed();
    let letGo = holds((url) => url.includes('/token'));
    const look = async (): Promise<void> => {
      const before = web.sent.length;
      document.dispatchEvent(new Event('visibilitychange'));
      await soon(() => expect(web.sent.length).toBeGreaterThan(before));
      await button('I tapped the link').click();
      letGo();
    };
    await look();
    await expect.element(says_(/^Not confirmed yet/)).toBeVisible();
    google.confirm(EMAIL);
    letGo = holds((url) => url.includes('/token'));
    says = [BUSY, problem(429, 'rate_limited', { retryAfter: 600 })];
    await look();
    await expect.element(says_(AGAIN)).toBeVisible();
    await button('Try again').click();
    await soon(() => expect(entries()).toHaveLength(2));
    await expect.element(says_(AGAIN)).not.toBeInTheDocument();
    await soon(() => expect(document.querySelector('.banner')).not.toBeNull());
  });

  describe.each(['Cancel the sign-up', 'Use another email'])(
    'heeds a tap on "%s" that comes while it looks by itself',
    (name) => {
      /** Comes back to the page, taps while the look has no answer yet, and lets the answer come. */
      const tapsMeanwhile = async (): Promise<void> => {
        const letGo = holds((url) => url.includes('/token'));
        const before = web.sent.length;
        const seen = (): boolean => document.dispatchEvent(new Event('visibilitychange'));
        try {
          seen();
          await soon(() => expect(web.sent.length).toBeGreaterThan(before));
          // A second look, which has nothing to do, must not pass for the end of the first.
          seen();
          await button(name).click();
          // The tap shows.
          await expect.element(button(name)).toBeDisabled();
          expect(await stored()).not.toBeNull();
        } finally {
          // A look that never ends keeps the lock of the sign-up from every test after this one.
          letGo();
        }
      };

      it('once the look is over', async () => {
        await mailed();
        await tapsMeanwhile();
        if (name === 'Use another email') await form();
        else await hasGone();
        expect(await stored()).toBeNull();
        expect(entries()).toEqual([]);
        expect(google.deleted).toEqual(['uid-1']);
      });

      it('and says so when the look has made the account', async () => {
        await mailed();
        google.confirm(EMAIL);
        await tapsMeanwhile();
        await codesShow();
        await expect.element(says_(/^It was too late to cancel/)).toBeVisible();
        expect(go).not.toHaveBeenCalled();
        await save();
        await hasGone();
      });
    },
  );

  it('does not look by itself once somebody is in', async () => {
    await mailed();
    world.session = ANA;
    world.timers.clock.advance(MINUTE);
    void app.syncNow('open');
    await expect.element(heading("You're already signed in")).toBeVisible();
    web.sent.length = 0;
    document.dispatchEvent(new Event('visibilitychange'));
    await pause(300);
    expect(web.sent.filter(({ url }) => url.includes('/token'))).toEqual([]);
  });

  it('gives the codes the name and the invite of the sign-up that another tab began', async () => {
    await mailed();
    const mine = await stored();
    if (mine === null) throw new Error('there is nothing');
    await app.signup.put({ ...mine, name: 'Kim', invite: { id: OTHER, secret: SECRET } });
    google.confirm(EMAIL);
    const { answer } = web;
    web.answer = async (r) => {
      const given = await answer(r);
      if (!r.url.endsWith('/api/auth/signup')) return given;
      return { json: { ...signedIn(ANA), account: { ...MINE, name: 'Kim' }, codes: CODES } };
    };
    await button('I tapped the link').click();
    await codesShow();
    expect(document.body.textContent).toContain('codes for Kim');
    expect(document.body.textContent).not.toContain('codes for Lee');
    await save();
    await hasGone();
    expect(await unseen()).toEqual([]);
  });

  it('goes back to the form with what was typed when the email was wrong', async () => {
    await mailed();
    await button('Use another email').click();
    await form();
    await expect.element(field('Your name')).toHaveValue('Lee');
    await expect.element(field('Email')).toHaveValue(EMAIL);
    expect(newPassword().value).toBe('');
    expect(await stored()).toBeNull();
    // Nobody has confirmed it, so nobody needs the login.
    expect(google.deleted).toEqual(['uid-1']);
    // Nothing else keeps the invite now.
    expect(opened.link).toEqual(linkOf());
    await sends(PASSWORD, 'other@example.com');
    await expect.element(says_(/^We sent a link to/)).toHaveTextContent('other@example.com');
  });

  it.each(['at once', 'after the page was closed'])(
    'is gone from the phone when the person changed their mind: %s',
    async (when) => {
      app = await world.started();
      const shown = await screen();
      await button('Use an email and password instead').click();
      await sends();
      await expect.element(heading('Check your email')).toBeVisible();
      if (when !== 'at once') await reopened(shown);
      await expect.element(heading('Check your email')).toBeVisible();
      // It is no matter of the network.
      await world.network(false);
      await button('Cancel the sign-up').click();
      await hasGone();
      expect(await stored()).toBeNull();
      expect(opened.link).toBeNull();
    },
  );

  it.each(['with the link', 'without it'])(
    'goes on after the page was closed, and asks for the password once: %s',
    async (how) => {
      app = await world.started();
      let shown = await screen();
      await button('Use an email and password instead').click();
      await sends();
      await expect.element(heading('Check your email')).toBeVisible();
      google.confirm(EMAIL);
      web.sent.length = 0;
      shown = await reopened(shown);
      if (how === 'with the link') {
        await shown.unmount();
        await screen();
      }
      await expect.element(says_(/^Look for an email from us to/)).toHaveTextContent(EMAIL);
      await expect.element(button('Send it again')).not.toBeInTheDocument();
      // The password manager fills in the one for this email.
      expect(find<HTMLInputElement>(document.body, 'input[autocomplete="username"]').value).toBe(
        EMAIL,
      );
      // Nothing is lost when this page loads again.
      expect(isHeld('signup')).toBe(false);
      expect(web.sent).toEqual([]);
      await button('I tapped the link').click();
      await expect.element(says_('Type your password.')).toBeVisible();
      await userEvent.fill(oldPassword(), 'not this one at all');
      await button('I tapped the link').click();
      await expect.element(says_("That email and password don't match.")).toBeVisible();
      // It stands at the field, where it can be mended.
      await soon(() => expect(document.activeElement).toBe(oldPassword()));
      expect(oldPassword()).toHaveAccessibleDescription(/don't match\.$/);
      await userEvent.fill(oldPassword(), PASSWORD);
      says = [BUSY];
      await button('I tapped the link').click();
      await expect.element(says_(AGAIN)).toBeVisible();
      // The phone has a login now, and needs no password any more.
      await soon(() => expect(document.querySelector('input[type="password"]')).toBeNull());
      await button('Try again').click();
      await codesShow();
      await expect.element(page.getByText('Recovery codes (Lee)')).not.toBeInTheDocument();
      expect(find<HTMLInputElement>(document.body, 'input[autocomplete="username"]').value).toBe(
        'Recovery codes (Lee)',
      );
    },
  );

  it.each([
    ['passkey', 'the person stays'],
    ['passkey', 'the page is opened again'],
    ['password', 'the page is opened again'],
    ['password', 'the person tries again'],
  ] as const)('has a note with a name when only the session arrived (%s, %s)', async (by, how) => {
    await show();
    if (by === 'password') {
      await button('Use an email and password instead').click();
      await sends();
      await expect.element(heading('Check your email')).toBeVisible();
    } else await field('Your name').fill('Lee');
    web.answer = (r) => {
      // The server made the account, and its cookie came; the ten codes did not.
      if (/\/(signup|verify)$/.test(r.url)) world.session = ANA;
      return google.answer(r) ?? ours(r.url);
    };
    says = [new Error('the body was cut off'), problem(409, 'conflict')];
    // Whoever closes the page does so while the request is on its way.
    const isClosed = how === 'the page is opened again';
    const letGo = holds((url) => isClosed && /\/(signup|verify)$/.test(url));
    if (by === 'password') {
      google.confirm(EMAIL);
      await button('I tapped the link').click();
    } else await button('Create a passkey').click();
    await soon(() => expect(entries()).toHaveLength(1));
    if (!isClosed) {
      if (by === 'password') await button('Try again').click();
      // They need not sign in, because they are in.
      await expect.element(heading("You're already signed in")).toBeVisible();
    } else {
      app.close();
      letGo();
      await world.stop(app);
      app = await world.started();
    }
    await soon(() => expect(app.lostCodes).toBe(1));
    expect(await unseen()).toMatchObject([{ by, invite: ID, account: ANA.account }]);
    // The next person on this phone must not see whose sign-up that was.
    await soon(async () => expect(await stored()).toBeNull());
  });

  it('has a note with a name also when another invite was refused before', async () => {
    // Every prompt makes a passkey of its own.
    prompts.answers = [() => PASSKEY, () => ({ ...PASSKEY, id: 'b3RoZXI' })];
    await show();
    await field('Your name').fill('Lee');
    says = [problem(403, 'invite_invalid')];
    await button('Create a passkey').click();
    await soon(async () => expect(await unseen()).toHaveLength(1));
    await soon(() => expect(document.body.textContent).not.toContain('Create a passkey'));
    const second = 'B'.repeat(22);
    document.body.innerHTML = '';
    await screen(linkOf(second));
    await field('Your name').fill('Lee');
    web.answer = (r) => {
      if (r.url.endsWith('/verify')) world.session = ANA;
      return google.answer(r) ?? ours(r.url);
    };
    says = [new Error('the body was cut off')];
    await button('Create a passkey').click();
    await soon(() => expect(app.lostCodes).toBe(1));
    expect((await unseen()).find(({ invite }) => invite === second)?.account).toBe(ANA.account);
    expect((await unseen()).find(({ invite }) => invite === ID)?.account).toBeNull();
  });

  it('leaves the codes where they are when the same link is opened once more', async () => {
    await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await codesShow();
    opened.put(linkOf());
    await pause(300);
    expect(document.querySelectorAll('ol li')).toHaveLength(10);
    // The phone forgets the note first, so that no other tab says that nobody saw them.
    const update = app.settings.update.bind(app.settings);
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((done) => (letGo = done));
    vi.spyOn(app.settings, 'update').mockImplementation(async (make) => {
      await held;
      return update(make);
    });
    await save();
    await pause();
    expect(go).not.toHaveBeenCalled();
    letGo();
    await soon(() => expect(go).toHaveBeenCalled());
    expect(await unseen()).toEqual([]);
  });

  it('is judged by the last look at it, however late an earlier one has its answer', async () => {
    checks = [{ json: { state: 'used' } }];
    let isFirst = true;
    const letGo = holds((url) => {
      const was = isFirst && url === '/api/invites/check';
      if (was) isFirst = false;
      return was;
    });
    await show();
    await soon(() => expect(sentTo('/api/invites/check')).toHaveLength(1));
    opened.put(linkOf());
    await form();
    letGo();
    await pause(300);
    await form();
  });

  it.each(['without its secret', 'whole'])(
    'is shown to nobody who comes with another invite (%s)',
    async (how) => {
      app = await world.started();
      const shown = await screen();
      await button('Use an email and password instead').click();
      await sends();
      await expect.element(heading('Check your email')).toBeVisible();
      await shown.unmount();
      opened.clear();
      // Somebody else opens their own invite on this phone.
      await screen(how === 'whole' ? linkOf(OTHER) : null, OTHER);
      if (how === 'whole') {
        await form();
        await button('Use an email and password instead').click();
        expect([field('Your name'), field('Email')].map((one) => inputOf(one).value)).toEqual([
          '',
          '',
        ]);
      } else await expect.element(heading('Open the invite link again')).toBeVisible();
      expect(document.body.innerHTML).not.toContain(EMAIL);
      // The first person may still come back for theirs.
      expect(await stored()).toMatchObject({ email: EMAIL, invite: { id: ID } });
    },
  );

  it('leads to the sign-in after an answer that was lost', async () => {
    await mailed();
    google.confirm(EMAIL);
    says = [LOST];
    await button('I tapped the link').click();
    await expect.element(button('Try again')).toBeVisible();
    says = [problem(409, 'conflict')];
    await button('Try again').click();
    await expect.element(heading('Sign in to go on')).toBeVisible();
    await expect.element(says_(/^You may already have an account/)).toBeVisible();
    await button('Sign in').click();
    await hasGone('/signin');
  });

  it('ends with a word when the invite went to somebody else meanwhile', async () => {
    await mailed();
    google.confirm(EMAIL);
    says = [problem(403, 'invite_invalid')];
    await button('I tapped the link').click();
    await expect.element(heading("This sign-up can't go on")).toHaveFocus();
    await expect.element(says_(/^This invite link isn't valid anymore/)).toBeVisible();
    expect(await stored()).toBeNull();
  });

  it('gives a new invite the form, although another sign-up waits', async () => {
    await mailed();
    document.body.innerHTML = '';
    await screen(linkOf('B'.repeat(22)));
    await form();
  });
});

describe('what is typed', () => {
  it('is gone when the page is hidden for good, as far as it is secret', async () => {
    await show();
    await button('Use an email and password instead').click();
    await field('Email').fill(EMAIL);
    await userEvent.fill(newPassword(), PASSWORD);
    for (const what of ['pagehide', 'pageshow'])
      dispatchEvent(new PageTransitionEvent(what, { persisted: true }));
    await soon(() => expect(newPassword().value).toBe(''));
    await expect.element(field('Email')).toHaveValue(EMAIL);
  });

  it('stays when the other form is opened', async () => {
    await show();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await codesShow();
  });
});

describe('what a guest left whose session has ended', () => {
  const TITLE = '2 changes were made as a guest';
  const KIM = 'Kim Kowalski';
  beforeEach(async () => {
    world.session = GUEST;
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    app = await world.started();
    await world.pass(5_000);
    await world.network(false);
    await app.create(addSeat(1, seat(8), { name: KIM }));
    world.timers.clock.advance(3 * DAY);
    await app.create(addSeat(2, seat(9), { name: `${KIM} jr` }));
    world.session = null;
    await world.network(true);
    await world.pass(MINUTE);
    expect(app).toMatchObject({ phase: 'signed_out', unsent: { keptGuest: 2 } });
  });
  const queue = async (): Promise<string[]> => (await app.store.outbox()).map(({ id }) => id);
  /** Waits until the question is there and listens. */
  const asked = async (title = TITLE): Promise<void> => {
    await expect.element(page.getByRole('heading', { name: title })).toBeVisible();
    await pause();
  };

  it('is asked about before a passkey is made, and goes only with the account', async () => {
    const { container } = await screen();
    await field('Your name').fill('Lee');
    web.sent.length = 0;
    await button('Create a passkey').click();
    await asked();
    const first = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(
      (await app.store.outbox())[0]?.queuedAt,
    );
    await expect.element(says_(`The oldest is from ${first}. They will be removed`)).toBeVisible();
    expect(prompts.count).toBe(0);
    expect(web.sent).toEqual([]);
    for (const name of [KIM, uuid('op', 1), G]) expect(document.body.innerHTML).not.toContain(name);
    await expectNoAxe(container);
    says = [BUSY];
    await button('Sign up and remove them').click();
    await expect.element(says_(AGAIN)).toBeVisible();
    // It did not work, so nothing is gone.
    expect(await queue()).toHaveLength(2);
    await button('Try again').click();
    await codesShow();
    expect(await queue()).toEqual([]);
    expect(app.discarded).toBe(0);
  });

  it('is asked about once more when more came after the tap on the email', async () => {
    await screen();
    await button('Use an email and password instead').click();
    await sends();
    await asked();
    await button('Sign up and remove them').click();
    await expect.element(heading('Check your email')).toBeVisible();
    google.confirm(EMAIL);
    const last = (await app.store.outbox()).at(-1);
    if (last === undefined) throw new Error('there is nothing');
    const op = addSeat(9, seat(7), { name: KIM });
    const { answer } = web;
    web.answer = async (r) => {
      // Another tab puts it there while this one asks for its token.
      if (r.url.includes('/token'))
        await app.store.commit({ outboxPut: [{ ...last, id: uuid('op', 9), n: last.n + 1, op }] });
      return answer(r);
    };
    await button('I tapped the link').click();
    await asked('3 changes were made as a guest');
    expect(entries()).toEqual([]);
  });

  it('is not asked about any more when the page went away before the question', async () => {
    await screen();
    await field('Your name').fill('Lee');
    let letGo: () => void = () => undefined;
    const held = new Promise<boolean>((done) => (letGo = () => done(true)));
    const waits = vi.spyOn(app, 'finishSignOut').mockReturnValueOnce(held);
    await button('Create a passkey').click();
    await soon(() => expect(waits).toHaveBeenCalled());
    for (const what of ['pagehide', 'pageshow'])
      dispatchEvent(new PageTransitionEvent(what, { persisted: true }));
    letGo();
    await pause(300);
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(prompts.count).toBe(0);
  });

  it('stays when the person closes the question', async () => {
    await screen();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await asked();
    await button('Close').click();
    await soon(() => expect(document.querySelector('dialog[open]')).toBeNull());
    expect(await queue()).toHaveLength(2);
    expect(prompts.count).toBe(0);
    // The next tap asks again.
    await button('Create a passkey').click();
    await asked();
  });

  it('is asked about before the form with the password is sent, and again after a restart', async () => {
    const shown = await screen();
    await button('Use an email and password instead').click();
    await sends();
    await asked();
    expect(google.users.size).toBe(0);
    await button('Sign up and remove them').click();
    await expect.element(heading('Check your email')).toBeVisible();
    expect(await queue()).toHaveLength(2);
    google.confirm(EMAIL);
    await reopened(shown);
    await expect.element(heading('Check your email')).toBeVisible();
    await userEvent.fill(oldPassword(), PASSWORD);
    await button('I tapped the link').click();
    await asked();
    expect(entries()).toEqual([]);
    await button('Sign up and remove them').click();
    await codesShow();
    expect(await queue()).toEqual([]);
  });

  it('is asked about again when more of it came', async () => {
    await screen();
    await field('Your name').fill('Lee');
    await button('Create a passkey').click();
    await asked();
    const last = (await app.store.outbox()).at(-1);
    if (last === undefined) throw new Error('there is nothing');
    const op = addSeat(9, seat(7), { name: KIM });
    await app.store.commit({ outboxPut: [{ ...last, id: uuid('op', 9), n: last.n + 1, op }] });
    await button('Sign up and remove them').click();
    await asked('3 changes were made as a guest');
    expect(entries()).toEqual([]);
    expect(await queue()).toHaveLength(3);
  });

  it('is asked about again when the page was hidden for good meanwhile', async () => {
    await screen();
    await field('Your name').fill('Lee');
    prompts.answers = [closes, () => PASSKEY];
    await button('Create a passkey').click();
    await asked();
    await button('Sign up and remove them').click();
    await soon(() => expect(prompts.count).toBe(1));
    dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await button('Create a passkey').click();
    await asked();
    expect(prompts.count).toBe(1);
  });
});
