import type { ComponentProps } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../src/lib/app/app.svelte';
import { Leave, type Go } from '../../src/lib/app/leave.svelte';
import { opened } from '../../src/lib/app/links';
import { isHeld } from '../../src/lib/app/update.svelte';
import { setMarker } from '../../src/lib/app/wipe';
import { firebaseClient } from '../../src/lib/auth/firebase';
import { endPasskeys } from '../../src/lib/auth/passkey';
import type { OutboxItem } from '../../src/lib/sync';
import PasskeyOffer from '../../src/lib/ui/PasskeyOffer.svelte';
import SignIn from '../../src/lib/ui/SignIn.svelte';
import { CONFIG, FakeGoogle, refuse, subjectOf } from '../node/auth/google';
import { FakeWeb, type Answer } from '../node/auth/web';
import { addBill, addComment, addSeat, G, seat, uuid } from '../node/sync/helpers/make';
import { ANA } from '../node/sync/helpers/phone';
import { GUEST, signedIn, syncsGet, World } from './app/tab';
import { until } from './db/names';
import { pushState } from './fixtures/navigation';
import { page as address } from './fixtures/state.svelte';
import { expectNoAxe } from './ui/axe';
import { expectNoOverflow, find, resetPage, smallTargets, THEMES, useTheme } from './ui/look';

const EMAIL = 'ana@example.com';
const PASSWORD = 'four words nobody knows';
const CODE = 'ABCD-EFGH-JKMN-PQRS';
const MINUTE = 60_000;
/** For how long a sheet does not listen. */
const DEAF = 450;
const WRONG = "That email and password don't match.";
const AGAIN = "That didn't go through. Try again in a moment.";
const BUSY: Answer = { status: 409, json: { code: 'busy' } };
const LOST = new TypeError('failed');

let world: World;
let web: FakeWeb;
let google: FakeGoogle;
let app: App;
let go: Mock<Go>;
let hasPasskey: boolean;
/** What our server says to the next sign-ins; it lets Ana in when there is nothing here. */
let says: Answer[];

vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  world = new World();
  world.session = null;
  google = new FakeGoogle();
  google.add(EMAIL, PASSWORD, true);
  hasPasskey = false;
  says = [];
  web = new FakeWeb().install();
  web.answer = (r) => google.answer(r) ?? ours(r.url);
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
  Reflect.deleteProperty(navigator, 'credentials');
});

const isEntry = (url: string): boolean => /\/(signin|recovery|verify)$/.test(url);
function ours(url: string): Answer {
  if (url === '/api/auth/reset') return says.shift() ?? { json: {} };
  if (url.endsWith('/passkey/options')) return { json: { options: OPTIONS } };
  if (!isEntry(url)) return new Error('nobody_answers');
  const next = says.shift();
  if (next !== undefined) return next;
  world.session = ANA;
  return { json: signedIn(ANA) };
}
const sentTo = (end: string): string[] =>
  web.sent.filter(({ url }) => (url.split('?')[0] ?? '').endsWith(end)).map(({ body }) => body);
const tokens = (): string[] =>
  sentTo('/api/auth/signin').map((body) => (JSON.parse(body) as { idToken: string }).idToken);

/** Shows the screen on the phone of the world. */
async function show(from = '/g/one'): Promise<ReturnType<typeof render>> {
  app = await world.started();
  return screen(from);
}
function screen(
  from = '/g/one',
  keeps = (): Promise<boolean> => Promise.resolve(hasPasskey),
  steps?: ComponentProps<typeof SignIn>['steps'],
): ReturnType<typeof render> {
  const leave = new Leave();
  leave.start(go);
  leave.arrived();
  return render(SignIn, {
    app,
    leave,
    from,
    ...(steps && { steps }),
    ports: {
      firebase: firebaseClient(CONFIG, web.fetch),
      clock: world.timers.clock,
      hasPasskey: keeps,
    },
  });
}
/** The steps in the history, as the route gives them. */
const steps = {
  get at() {
    return address.state.signin ?? null;
  },
  open: (signin: NonNullable<App.PageState['signin']>) => pushState('', { signin }),
  back: () => history.back(),
};
const isPlaced = (): boolean => 'signin' in ((history.state ?? {}) as object);
const button = (name: string) => page.getByRole('button', { name, exact: true });
const heading = (name: string) => page.getByRole('heading', { level: 1, name });
const field = (name: string) => page.getByRole('textbox', { name });
const passwordField = (): HTMLInputElement =>
  find<HTMLInputElement>(document.body, 'input[autocomplete="current-password"]');
/**
 * Waits for something to be so. WebKit on Windows takes 0.1 seconds for each look at the store, and a sign-in
 * with something to ask looks more than 20 times.
 */
const soon = (is: () => void): Promise<void> => vi.waitFor(is, { timeout: 10_000 });
/** Types what somebody knows, and sends it. */
async function signIn(password = PASSWORD, email = EMAIL): Promise<void> {
  await field('Email').fill(email);
  await userEvent.fill(passwordField(), password);
  await button('Sign in').click();
}
const hasGone = (path = '/g/one'): Promise<void> =>
  soon(() => expect(go.mock.calls).toEqual([[path, true]]));
/** Leaves the page for another one and comes back to it, out of the memory of the browser. */
function hidePage(): void {
  for (const what of ['pagehide', 'pageshow'])
    dispatchEvent(new PageTransitionEvent(what, { persisted: true }));
}
/** Holds something until the test lets it go. */
function gate(): { held: Promise<void>; letGo: () => void } {
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((done) => (letGo = done));
  return { held, letGo: () => letGo() };
}
const pause = (): Promise<void> => new Promise((done) => setTimeout(done, DEAF));
/** Waits until there is a sheet and it listens. A tap that comes earlier does nothing, and nobody taps again. */
async function listens(): Promise<void> {
  await soon(() => expect(document.querySelector('dialog[open]')).not.toBeNull());
  await pause();
}

describe('the screen', () => {
  it('has the passkey first, then the password, then the ways for who has neither', async () => {
    await show();
    const names = [...document.querySelectorAll('main a, main button')].map(
      (each) => each.getAttribute('aria-label') ?? each.textContent.trim(),
    );
    expect(names).toEqual([
      ...['Back', 'Use a passkey', 'Show', 'Sign in'],
      ...['Forgot your password?', 'Use a recovery code'],
    ]);
    expect(find(document.body, 'main [data-kind="main"]').textContent).toContain('passkey');
  });

  it('lets a phone fill in what it knows', async () => {
    await show();
    await expect.element(field('Email')).toHaveAttribute('autocomplete', 'username webauthn');
    expect(passwordField().type).toBe('password');
  });

  it.each(['ways', 'Forgot your password?', 'Use a recovery code'])(
    'can be used by everybody: %s',
    async (step) => {
      const { container } = await show();
      if (step !== 'ways') await button(step).click();
      for (const theme of THEMES) {
        useTheme(theme);
        await expectNoAxe(container);
      }
      expect(smallTargets(container)).toEqual([]);
      document.documentElement.style.fontSize = '200%';
      expectNoOverflow(container);
    },
  );

  it('moves the focus to the heading of each step, and leads back', async () => {
    await show();
    for (const step of ['Forgot your password?', 'Use a recovery code']) {
      await button(step).click();
      await expect.element(heading(step)).toHaveFocus();
      await button('Sign in another way').click();
      await expect.element(heading('Sign in')).toHaveFocus();
    }
  });

  it('leads back with the arrow too', async () => {
    await show();
    for (const step of ['Forgot your password?', 'Use a recovery code']) {
      await button(step).click();
      await expect.element(heading(step)).toHaveFocus();
      await button('Back').click();
      await expect.element(heading('Sign in')).toHaveFocus();
    }
    expect(go).not.toHaveBeenCalled();
  });

  it('turns off whatever else could be tapped while a try runs', async () => {
    await show();
    const { held, letGo } = gate();
    const { answer } = web;
    web.answer = async (r) => {
      await held;
      return answer(r);
    };
    const off = (): string[] =>
      [...document.querySelectorAll<HTMLButtonElement>('main button:disabled')].map((each) =>
        each.textContent.trim(),
      );
    await signIn('wrong');
    await expect.element(button('Sign in')).toHaveAttribute('aria-busy', 'true');
    expect(off()).toEqual(['Use a passkey', 'Forgot your password?', 'Use a recovery code']);
    letGo();
    await expect.element(page.getByText(WRONG)).toBeVisible();
    expect(off()).toEqual([]);
  });

  it('has no password any more when somebody comes back to it from another step', async () => {
    await show();
    await userEvent.fill(passwordField(), PASSWORD);
    await button('Use a recovery code').click();
    await button('Sign in another way').click();
    await expect.element(heading('Sign in')).toBeVisible();
    expect(passwordField().value).toBe('');
  });
});

describe('a field that is empty', () => {
  const [NO_EMAIL, NO_PASSWORD] = ['Type your email address.', 'Type your password first.'];
  /** What went out with something that was typed; the browser asks for passkeys by itself. */
  const sentSecrets = (): string[] => [...sentTo(':signInWithPassword'), ...sentTo('/recovery')];
  const input = (kind: string): HTMLElement =>
    find(document.body, `input[autocomplete^="${kind}"]`);

  it.each([
    ['the email', '', PASSWORD, NO_EMAIL, 'username'],
    ['the password', EMAIL, '', NO_PASSWORD, 'current-password'],
    ['both', ' ', '', NO_EMAIL, 'username'],
  ])(
    'is named, gets the focus, and nothing is sent or taken: %s',
    async (_what, email, password, text, kind) => {
      await show();
      await signIn(password, email);
      await expect.element(page.getByText(text)).toBeVisible();
      await soon(() => expect(document.activeElement).toBe(input(kind)));
      expect(input(kind).getAttribute('aria-invalid')).toBe('true');
      expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
      expect(passwordField().value).toBe(password);
      expect(sentSecrets()).toEqual([]);
      await expect.element(page.getByText(WRONG)).not.toBeInTheDocument();
      await signIn();
      await hasGone();
    },
  );

  it('may be that of the recovery code', async () => {
    await show();
    await button('Use a recovery code').click();
    await field('Recovery code').fill('  ');
    await button('Sign in').click();
    await expect.element(page.getByText('Type your recovery code.')).toBeVisible();
    await expect.element(field('Recovery code')).toHaveFocus();
    expect(sentSecrets()).toEqual([]);
  });

  it.each(['', EMAIL])(
    'gets the focus from Enter in the one for the email, unsaid: "%s"',
    async (email) => {
      await show();
      await field('Email').fill(email);
      await field('Email').click();
      await userEvent.keyboard('{Enter}');
      await soon(() => expect(document.activeElement).toBe(input('current-password')));
      await pause();
      expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
      expect(sentSecrets()).toEqual([]);
      // The button does not say "next", and whoever taps it hears what is missing.
      await button('Sign in').click();
      await expect.element(page.getByText(email === '' ? NO_EMAIL : NO_PASSWORD)).toBeVisible();
    },
  );

  it('is none when both were filled in, and Enter in the one for the email signs in', async () => {
    await show();
    await field('Email').fill(EMAIL);
    await userEvent.fill(passwordField(), PASSWORD);
    await field('Email').click();
    await userEvent.keyboard('{Enter}');
    await hasGone();
    expect(sentSecrets()).toHaveLength(1);
  });

  it('is what the keyboard of the phone leads to next', async () => {
    await show();
    expect(input('username').getAttribute('enterkeyhint')).toBe('next');
    await userEvent.fill(passwordField(), PASSWORD);
    await expect.element(field('Email')).toHaveAttribute('enterkeyhint', 'go');
    expect(passwordField().getAttribute('enterkeyhint')).toBe('go');
  });
});

describe('the focus after a refusal', () => {
  it('is in the field that is typed anew', async () => {
    await show();
    await signIn('wrong');
    await soon(() => expect(document.activeElement).toBe(passwordField()));
    await button('Use a recovery code').click();
    says = [{ status: 401, json: { code: 'code_invalid' } }];
    await field('Recovery code').fill(CODE);
    await button('Sign in').click();
    await expect.element(page.getByText(/^That code didn't work/)).toBeVisible();
    await expect.element(field('Recovery code')).toHaveFocus();
    await button('Sign in another way').click();
    await button('Forgot your password?').click();
    await field('Email').fill('no email');
    await button('Send the link').click();
    await expect.element(field('Email')).toHaveFocus();
  });

  it('is in the field too when the button that tries again went', async () => {
    await show();
    says = [LOST];
    await signIn();
    await expect.element(button('Try again')).toBeVisible();
    // The server takes no proof that is so old, so the password is asked for once more.
    world.timers.clock.advance(4 * MINUTE);
    await button('Try again').click();
    await expect.element(page.getByText('Type your password again to go on.')).toBeVisible();
    await soon(() => expect(document.activeElement).toBe(passwordField()));
  });

  it('stays where the person has gone meanwhile', async () => {
    await show();
    const { held, letGo } = gate();
    const { answer } = web;
    web.answer = async (r) => {
      await held;
      return answer(r);
    };
    await signIn('wrong');
    await field('Email').click();
    letGo();
    await expect.element(page.getByText(WRONG)).toBeVisible();
    await pause();
    await expect.element(field('Email')).toHaveFocus();
  });
});

describe('an email and a password', () => {
  it('lead to the group whose link is open, also from a page beside it', async () => {
    const link = { kind: 'group', id: 'one', secret: 'L'.repeat(22) } as const;
    await show('/privacy');
    opened.put(link);
    await signIn();
    await hasGone('/g/one');
    expect(opened.link).toEqual(link);
    opened.clear();
  });

  it.each([
    ['too many tries', 'TOO_MANY_ATTEMPTS_TRY_LATER'],
    ['a login service without passwords', 'OPERATION_NOT_ALLOWED'],
  ])('are not called wrong when it was %s', async (_what, code) => {
    await show();
    google.instead = { signInWithPassword: refuse(code) };
    await signIn();
    await soon(() => expect(document.querySelector('main .banner')).not.toBeNull());
    expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
    await expect.element(page.getByText(WRONG)).not.toBeInTheDocument();
  });

  it('lead to where the person came from, and are nowhere any more', async () => {
    await show();
    let held = 'nothing was sent';
    const { answer } = web;
    web.answer = async (r) => {
      await new Promise((done) => setTimeout(done, 20));
      if (r.url.includes('signInWithPassword')) held = passwordField().value;
      return answer(r);
    };
    await signIn();
    await hasGone();
    expect(held).toBe('');
    expect(app).toMatchObject({ phase: 'ready', identity: ANA, asking: false });
    expect(tokens()).toHaveLength(1);
    expect(location.href + JSON.stringify(history.state)).not.toMatch(/ana@|four|eyJ/);
    expect(document.body.innerHTML).not.toMatch(/four words|eyJ/);
  });

  it('are answered in the same way whether the email is known or not', async () => {
    await show();
    const seen: string[] = [];
    google.instead = {};
    for (const [email, password] of [
      [EMAIL, 'a wrong password'],
      ['nobody@example.com', PASSWORD],
    ] as const) {
      await signIn(password, email);
      await expect.element(page.getByText(WRONG)).toBeVisible();
      seen.push(find(document.body, 'main').innerHTML);
    }
    // An account that was turned off is known, so its answer has to be the same as well.
    google.instead = { signInWithPassword: refuse('USER_DISABLED') };
    await signIn();
    await soon(() => expect(sentTo(':signInWithPassword')).toHaveLength(3));
    await expect.element(page.getByText(WRONG)).toBeVisible();
    seen.push(find(document.body, 'main').innerHTML);
    expect(new Set(seen).size).toBe(1);
    expect(passwordField().value).toBe('');
    expect(tokens()).toEqual([]);
    expect(go).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'busy'],
    [503, 'upstream_unavailable'],
  ])('can be tried again without the password after %s %s', async (status, code) => {
    await show();
    says = [
      { status, json: { code } },
      { status, json: { code } },
    ];
    await signIn();
    await expect.element(page.getByText(AGAIN)).toBeVisible();
    await expect.element(page.getByText(WRONG)).not.toBeInTheDocument();
    world.timers.clock.advance(4 * MINUTE - 1);
    await button('Try again').click();
    await soon(() => expect(tokens()).toHaveLength(2));
    const [one, two] = tokens();
    expect(two).toBe(one);
    // The server takes no token that is older.
    world.timers.clock.advance(1);
    await button('Try again').click();
    await expect.element(page.getByText('Type your password again to go on.')).toBeVisible();
    await expect.element(button('Try again')).not.toBeInTheDocument();
    expect(tokens()).toHaveLength(2);
    await signIn();
    await hasGone();
  });

  it('say so when the account is turned off, and when an answer was lost', async () => {
    await show();
    says = [{ status: 403, json: { code: 'account_deactivated' } }, LOST];
    await signIn();
    await expect.element(page.getByText(/^This account is turned off/)).toBeVisible();
    await signIn();
    await expect
      .element(page.getByText('Your sign-in may have gone through. Try again.'))
      .toBeVisible();
    expect(app.asking).toBe(true);
    await button('Try again').click();
    await hasGone();
    expect(new Set(tokens().slice(1)).size).toBe(1);
  });

  it('are sent once, however often somebody taps', async () => {
    await show();
    await field('Email').fill(EMAIL);
    await userEvent.fill(passwordField(), PASSWORD);
    const send = button('Sign in').element() as HTMLElement;
    const passkey = button('Use a passkey').element() as HTMLElement;
    send.click();
    send.click();
    passkey.click();
    send.click();
    await hasGone();
    expect(sentTo(':signInWithPassword')).toHaveLength(1);
    expect(tokens()).toHaveLength(1);
    expect(sentTo('/verify')).toEqual([]);
  });

  it('stay in their fields while there is no network', async () => {
    await show();
    await world.network(false);
    await signIn();
    await expect.element(page.getByText(/^Pitchkin can't be reached/)).toBeVisible();
    expect(sentTo(':signInWithPassword')).toEqual([]);
    expect(passwordField().value).toBe(PASSWORD);
    await world.network(true);
    await button('Sign in').click();
    await hasGone();
  });

  it('are gone when the page is hidden for good', async () => {
    await show();
    await field('Email').fill(EMAIL);
    await userEvent.fill(passwordField(), PASSWORD);
    hidePage();
    await soon(() => expect(passwordField().value).toBe(''));
    await button('Use a recovery code').click();
    await field('Recovery code').fill(CODE);
    hidePage();
    await expect.element(field('Recovery code')).toHaveValue('');
  });

  it('are wanted again by a page that was hidden', async () => {
    await show();
    says = [BUSY];
    await signIn();
    await expect.element(page.getByText(AGAIN)).toBeVisible();
    hidePage();
    await button('Try again').click();
    await expect.element(page.getByText('Type your password again to go on.')).toBeVisible();
    expect(tokens()).toHaveLength(1);
  });

  it('wait for a sign-out that is not finished, and say so', async () => {
    setMarker();
    world.before = ({ path }) => (path === '/api/auth/signout' ? { kind: 'offline' } : null);
    await show();
    await signIn();
    await expect.element(page.getByText(/^This phone hasn't finished signing out/)).toBeVisible();
    expect(web.sent).toEqual([]);
    world.before = ({ path }) => (path === '/api/auth/signout' ? { kind: 'ok', body: {} } : null);
    // The email is still there and the password too, because nothing was sent.
    await button('Sign in').click();
    await until(() => go.mock.calls.length > 0);
  });
});

describe('a login without an account', () => {
  const none: Answer = { status: 403, json: { code: 'no_account' } };
  beforeEach(async () => {
    await show();
    says = [none, none];
    await signIn();
    await expect.element(heading('No account yet')).toHaveFocus();
    await expect.element(page.getByText('This login has no Pitchkin account.')).toBeVisible();
  });

  it('can be removed', async () => {
    await button('Remove the login').click();
    await expect.element(page.getByText('The login is removed.')).toBeVisible();
    expect(google.deleted).toEqual(['uid-1']);
    await expect.element(heading('Sign in')).toHaveFocus();
  });

  it('asks for the password again when it is too old to be removed', async () => {
    world.timers.clock.advance(4 * MINUTE);
    await button('Remove the login').click();
    await expect.element(page.getByText('Type your password again to go on.')).toBeVisible();
    // It is another step again, so its heading is what is told first.
    await expect.element(heading('Sign in')).toHaveFocus();
    expect(passwordField().getAttribute('aria-invalid')).toBe('true');
    expect(google.deleted).toEqual([]);
  });

  it('says why it is still there, and removes it at the next try', async () => {
    says = [BUSY, none, none];
    await button('Remove the login').click();
    await expect.element(page.getByText(AGAIN)).toBeVisible();
    await button('Remove the login').click();
    await expect.element(page.getByText('The login is removed.')).toBeVisible();
    expect(google.deleted).toEqual(['uid-1']);
  });

  it('cannot be left while it is being removed', async () => {
    const { held, letGo } = gate();
    const { answer } = web;
    web.answer = async (r) => {
      await held;
      return answer(r);
    };
    await button('Remove the login').click();
    await expect.element(button('Sign in another way')).toBeDisabled();
    letGo();
    await expect.element(page.getByText('The login is removed.')).toBeVisible();
  });

  it('goes on with the link of an invite', async () => {
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(
      `${__PK_CONFIG__.origin}/i/owner#${'x'.repeat(43)}`,
    );
    await button('I have an invite link').click();
    await soon(() => expect(go.mock.calls).toEqual([['/i/owner']]));
  });
});

describe('a login without an account in the history', () => {
  const none: Answer = { status: 403, json: { code: 'no_account' } };
  beforeEach(async () => {
    app = await world.started();
    await screen('/g/one', undefined, steps);
    says = [none, none];
    await signIn();
    await expect.element(heading('No account yet')).toHaveFocus();
    await soon(() => expect(isPlaced()).toBe(true));
  });
  afterEach(() => (address.state = {}));

  it.each<[string, () => unknown]>([
    ['the arrow', () => button('Back').click()],
    ["the phone's Back", () => history.back()],
  ])('is left with %s, and nothing leads forward to it', async (_how, goBack) => {
    await goBack();
    await expect.element(heading('Sign in')).toHaveFocus();
    expect(isPlaced()).toBe(false);
    history.forward();
    await pause();
    await expect.element(heading('Sign in')).toBeVisible();
    await soon(() => expect(isPlaced()).toBe(false));
    // Nothing is lost by it: the same login leads there again.
    says = [none];
    await signIn();
    await expect.element(heading('No account yet')).toBeVisible();
    await button('Back').click();
    await soon(() => expect(isPlaced()).toBe(false));
  });

  it('stays while it is being removed, and its entry goes with it', async () => {
    const { held, letGo } = gate();
    const { answer } = web;
    web.answer = async (r) => {
      await held;
      return answer(r);
    };
    await button('Remove the login').click();
    history.back();
    await pause();
    await expect.element(heading('No account yet')).toBeVisible();
    await soon(() => expect(isPlaced()).toBe(true));
    letGo();
    await expect.element(page.getByText('The login is removed.')).toBeVisible();
    await soon(() => expect(isPlaced()).toBe(false));
    await expect.element(page.getByText('The login is removed.')).toBeVisible();
  });
});

it('lets a person go on in a browser that never says whether it can keep a passkey', async () => {
  app = await world.started();
  await screen('/g/one', () => new Promise(() => undefined));
  await signIn();
  await hasGone();
});

describe('a new password', () => {
  const SENT = /^If that email has an account, a reset link is on its way/;
  it('is asked for with the email that was typed, and the answer tells nobody whether it is known', async () => {
    await show();
    await field('Email').fill(` ${EMAIL} `);
    await button('Forgot your password?').click();
    await button('Send the link').click();
    await expect.element(heading('Check your email')).toHaveFocus();
    await expect.element(page.getByText(SENT)).toBeVisible();
    expect(sentTo('/api/auth/reset').map((body) => JSON.parse(body) as unknown)).toEqual([
      { email: EMAIL, locale: 'en' },
    ]);
    await button('Back').click();
    await expect.element(heading('Sign in')).toBeVisible();
  });

  it('says what is wrong with the email, or that no more emails go out today', async () => {
    await show();
    await button('Forgot your password?').click();
    await field('Email').fill('no email');
    await button('Send the link').click();
    await expect.element(page.getByText(/^That doesn't look like an email/)).toBeVisible();
    expect(sentTo('/api/auth/reset')).toEqual([]);
    says = [{ status: 429, json: { code: 'reset_busy' } }];
    await field('Email').fill(EMAIL);
    await button('Send the link').click();
    await expect.element(page.getByText(/^Reset emails are used up for today/)).toBeVisible();
    await button('Send the link').click();
    await expect.element(page.getByText(SENT)).toBeVisible();
  });

  it('is asked for once, however often somebody taps', async () => {
    await show();
    await field('Email').fill(EMAIL);
    await button('Forgot your password?').click();
    await expect.element(button('Send the link')).toBeVisible();
    const send = button('Send the link').element() as HTMLElement;
    send.click();
    send.click();
    await expect.element(heading('Check your email')).toBeVisible();
    expect(sentTo('/api/auth/reset')).toHaveLength(1);
    await button('Sign in').click();
    await expect.element(heading('Sign in')).toBeVisible();
  });

  it('does not bring back a person who has gone on', async () => {
    await show();
    await button('Forgot your password?').click();
    await field('Email').fill(EMAIL);
    let answer: (a: Answer) => void = () => undefined;
    web.answer = (r) =>
      r.url === '/api/auth/reset' ? new Promise((done) => (answer = done)) : ours(r.url);
    await button('Send the link').click();
    await soon(() => expect(sentTo('/api/auth/reset')).toHaveLength(1));
    await button('Sign in another way').click();
    await expect.element(heading('Sign in')).toBeVisible();
    answer({ json: {} });
    await pause();
    await expect.element(heading('Sign in')).toBeVisible();
  });
});

describe('a recovery code', () => {
  beforeEach(async () => {
    await show();
    await button('Use a recovery code').click();
  });

  it('signs in once, and says that it is used', async () => {
    await field('Recovery code').fill(' abcd efgh-jkmn\u2014pqrs ');
    await button('Sign in').click();
    await expect.element(heading("You're signed in")).toHaveFocus();
    await expect.element(page.getByText('You have used a recovery code.')).toBeVisible();
    expect(sentTo('/recovery')).toEqual([
      JSON.stringify({ code: 'abcdefghjkmnpqrs', locale: 'en' }),
    ]);
    // Without a place for a passkey there is nothing more to ask.
    await expect.element(button('Add a passkey')).not.toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
    await button('Continue').click();
    await hasGone();
  });

  it.each<[string, Answer, string | RegExp]>([
    ['refused', { status: 401, json: { code: 'code_invalid' } }, /^That code didn't work/],
    ['lost', LOST, /^Your sign-in may have gone through/],
    ['right', { json: signedIn(ANA) }, 'You have used a recovery code.'],
  ])('is heard of by a person who went back before the answer: %s', async (_how, says, text) => {
    const { held, letGo } = gate();
    const { answer } = web;
    web.answer = async (r) => {
      if (!r.url.endsWith('/recovery')) return answer(r);
      await held;
      return says;
    };
    await field('Recovery code').fill(CODE);
    await button('Sign in').click();
    await soon(() => expect(sentTo('/recovery')).toHaveLength(1));
    await button('Sign in another way').click();
    await expect.element(heading('Sign in')).toBeVisible();
    // It may still bring them in, so nothing else is sent beside it.
    for (const other of ['Use a passkey', 'Sign in', 'Use a recovery code'])
      await expect.element(button(other)).toBeDisabled();
    letGo();
    await expect.element(page.getByText(text)).toBeVisible();
  });

  it('leaves its field when it is sent, and has to be typed again', async () => {
    says = [{ status: 401, json: { code: 'code_invalid' } }, BUSY, LOST];
    for (const text of [
      "That code didn't work. Codes work once each.",
      AGAIN,
      /^Your sign-in may have gone through. Try again, and use another code/,
    ]) {
      await field('Recovery code').fill(CODE);
      await button('Sign in').click();
      await expect.element(page.getByText(text)).toBeVisible();
      await expect.element(field('Recovery code')).toHaveValue('');
      await expect.element(button('Try again')).not.toBeInTheDocument();
    }
    expect(document.body.innerHTML).not.toContain('ABCD');
  });
});

const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer;
const OPTIONS = {
  ...{ challenge: 'Y2hhbGxlbmdl', rp: { id: 'localhost', name: 'Pitchkin' } },
  ...{ user: { id: 'dXNlcg', name: 'Ana', displayName: 'Ana' }, pubKeyCredParams: [] },
};
/** What the browser gives after a face, a finger or a PIN. */
const PASSKEY = {
  ...{ id: 'cGFzc2tleQ', rawId: bytes('passkey'), type: 'public-key' },
  authenticatorAttachment: 'platform',
  response: {
    ...{ clientDataJSON: bytes('client'), authenticatorData: bytes('data') },
    ...{ signature: bytes('signed'), userHandle: null, attestationObject: bytes('made') },
    getTransports: () => ['internal'],
  },
  getClientExtensionResults: () => ({}),
};
type Ask = { signal: AbortSignal; mediation?: string };

/** A browser with passkeys, whose prompts a test answers. */
class FakePrompts {
  /** What the next prompts do that somebody tapped for; the last one stays. */
  answers: ((signal: AbortSignal) => unknown)[] = [() => PASSKEY];
  /** Answers the prompt that waits below the field. */
  pick: (answer: unknown) => void = () => undefined;
  /** What a prompt below the field does at once; it waits for a person otherwise. */
  waiting: (() => Promise<unknown>) | null = null;
  readonly asked: ('field' | 'tap')[] = [];

  constructor() {
    vi.stubGlobal(
      'PublicKeyCredential',
      Object.assign(() => undefined, {
        isConditionalMediationAvailable: () => Promise.resolve(true),
      }),
    );
    const ask = (o: Ask): Promise<unknown> => this.ask(o);
    Object.defineProperty(navigator, 'credentials', {
      value: { get: ask, create: ask },
      configurable: true,
    });
  }
  private ask({ signal, mediation }: Ask): Promise<unknown> {
    const isWaiting = mediation === 'conditional';
    this.asked.push(isWaiting ? 'field' : 'tap');
    if (!isWaiting) {
      const next = this.answers.length > 1 ? this.answers.shift() : this.answers[0];
      return Promise.resolve(next?.(signal));
    }
    if (this.waiting !== null) return this.waiting();
    return new Promise((done, fail) => {
      this.pick = done;
      signal.addEventListener('abort', () => fail(signal.reason as Error));
    });
  }
}
const canceled = (): Promise<never> => Promise.reject(new DOMException('no', 'NotAllowedError'));

describe('a passkey', () => {
  let prompts: FakePrompts;
  beforeEach(() => (prompts = new FakePrompts()));
  const taps = (): number => prompts.asked.filter((each) => each === 'tap').length;

  it('waits for nothing on the phone between the tap and the prompt', async () => {
    await show();
    await world.quiet();
    const read = vi.spyOn(app.store, 'read');
    let reads = -1;
    prompts.answers = [
      () => {
        reads = read.mock.calls.length;
        return PASSKEY;
      },
    ];
    await button('Use a passkey').click();
    await hasGone();
    expect(reads).toBe(0);
  });

  it('has its prompt taken away with the offer to add one', async () => {
    world.session = ANA;
    app = await world.started();
    let isAway = false;
    prompts.answers = [
      (signal) =>
        new Promise((_, fail) => {
          signal.addEventListener('abort', () => {
            isAway = true;
            fail(signal.reason as Error);
          });
        }),
    ];
    const ondone = vi.fn();
    const way = {
      enter: app.enter.bind(app),
      finishSignOut: app.finishSignOut.bind(app),
      settings: () => app.settings,
    };
    const { unmount } = await render(PasskeyOffer, { way, ondone });
    await button('Add a passkey').click();
    await soon(() => expect(taps()).toBe(1));
    void unmount();
    await soon(() => expect(isAway).toBe(true));
    expect(ondone).not.toHaveBeenCalled();
  });

  it('has the page stay until its prompt has an answer, though a sign-out was finished just now', async () => {
    let end = (): void => undefined;
    const slow = new Promise<void>((done) => (end = done));
    world.before = async ({ path }) => {
      if (path !== '/api/auth/signout') return null;
      await slow;
      return { kind: 'ok', body: {} };
    };
    setMarker();
    const reload = vi.fn();
    app = world.tab({ reload });
    const started = app.start();
    await screen();
    let loads = -1;
    prompts.answers = [
      async () => {
        // Longer than the page rests after the last thing that held it.
        await new Promise((done) => setTimeout(done, 2_000));
        loads = reload.mock.calls.length;
        return PASSKEY;
      },
    ];
    await button('Use a passkey').click();
    end();
    await started;
    await hasGone();
    expect(taps()).toBe(1);
    expect(loads).toBe(0);
    await soon(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('signs in, and asks nothing more', async () => {
    hasPasskey = true;
    await show();
    await button('Use a passkey').click();
    await hasGone();
    expect(sentTo('/verify')).toHaveLength(1);
    expect(taps()).toBe(1);
  });

  it('says nothing when the person closes the prompt, and why when it did not work', async () => {
    await show();
    prompts.answers = [canceled, () => PASSKEY];
    await button('Use a passkey').click();
    await soon(() => expect(taps()).toBe(1));
    await expect.element(button('Use a passkey')).not.toHaveAttribute('aria-busy');
    expect(document.querySelector('.banner')).toBeNull();
    says = [{ status: 401, json: { code: 'passkey_invalid' } }, BUSY];
    await button('Use a passkey').click();
    await expect.element(page.getByText(/^That passkey didn't work/)).toBeVisible();
    await expect.element(button('Try again')).not.toBeInTheDocument();
    await button('Use a passkey').click();
    await expect.element(page.getByText(AGAIN)).toBeVisible();
    // With options of its own, because those of the last one are used up.
    const { length } = sentTo('/passkey/options');
    await button('Try again').click();
    await hasGone();
    expect(sentTo('/passkey/options').length).toBeGreaterThan(length);
  });

  it('is offered below the field for the email, and comes in when it is picked there', async () => {
    await show();
    await soon(() => expect(prompts.asked).toEqual(['field']));
    prompts.pick(PASSKEY);
    await hasGone();
    expect(app.phase).toBe('ready');
  });

  it('comes in by itself when the server found the first try too late', async () => {
    await show();
    await soon(() => expect(prompts.asked).toEqual(['field']));
    says = [{ status: 401, json: { code: 'challenge_invalid' } }];
    prompts.pick(PASSKEY);
    await hasGone();
    expect(prompts.asked).toEqual(['field', 'tap']);
    expect(sentTo('/verify')).toHaveLength(2);
  });

  it('can be tried again when its answer was lost', async () => {
    await show();
    says = [LOST];
    await button('Use a passkey').click();
    const unsure = 'Your sign-in may have gone through. Try again.';
    await expect.element(page.getByText(unsure)).toBeVisible();
    await button('Try again').click();
    await hasGone();
  });

  it('is not sent beside a password when it is picked there', async () => {
    await show();
    await soon(() => expect(prompts.asked).toEqual(['field']));
    const { held, letGo } = gate();
    const real = app.finishSignOut.bind(app);
    const asked = vi.spyOn(app, 'finishSignOut').mockImplementation(async () => {
      await held;
      return real();
    });
    await signIn();
    await soon(() => expect(asked).toHaveBeenCalled());
    prompts.pick(PASSKEY);
    await pause();
    letGo();
    await hasGone();
    expect(sentTo('/verify')).toEqual([]);
  });

  it('is offered there only with a network', async () => {
    app = await world.started();
    await world.network(false);
    await screen();
    await pause();
    expect(prompts.asked).toEqual([]);
    expect(sentTo('/passkey/options')).toEqual([]);
    await world.network(true);
    await soon(() => expect(prompts.asked).toEqual(['field']));
  });

  it('is offered there again after a person closed the offer', async () => {
    let end: (e: Error) => void = () => undefined;
    prompts.waiting = () => new Promise((_, fail) => (end = fail));
    await show();
    await soon(() => expect(prompts.asked).toEqual(['field']));
    world.timers.clock.advance(2 * MINUTE);
    end(new DOMException('no', 'NotAllowedError'));
    await soon(() => expect(prompts.asked).toEqual(['field', 'field']));
  });

  it('is offered there again after a way in that did not work', async () => {
    await show();
    await soon(() => expect(prompts.asked).toEqual(['field']));
    await signIn('wrong');
    await expect.element(page.getByText(WRONG)).toBeVisible();
    await soon(() => expect(prompts.asked).toEqual(['field', 'field']));
    await button('Use a recovery code').click();
    await button('Sign in another way').click();
    await soon(() => expect(prompts.asked).toEqual(['field', 'field', 'field']));
  });

  it('is not offered there over and over by a browser that does not want to', async () => {
    prompts.waiting = canceled;
    await show();
    await soon(() => expect(prompts.asked).toEqual(['field']));
    await pause();
    expect(prompts.asked).toEqual(['field']);
  });

  describe('that is offered after a sign-in without one', () => {
    beforeEach(async () => {
      hasPasskey = true;
      await show();
      says = [];
      await signIn();
      await expect.element(heading("You're signed in")).toHaveFocus();
    });

    it('can be used by everybody', async () => {
      const container = find(document.body, 'main');
      for (const theme of THEMES) {
        useTheme(theme);
        await expectNoAxe(container);
      }
      expect(smallTargets(container)).toEqual([]);
    });

    it('is for a phone of the own only, which it says', async () => {
      const words = /Do this only on your own phone: whoever can unlock it can then sign in as you/;
      await expect.element(page.getByText(words)).toBeVisible();
    });

    it('is added, and gets the name of the device', async () => {
      await button('Add a passkey').click();
      await hasGone();
      const sent = JSON.parse(sentTo('/verify')[0] ?? '') as Record<string, string>;
      expect(sent).toMatchObject({ purpose: 'add' });
      expect(sent['label']).toMatch(/^(Windows|Mac|My device|iPhone|iPad|Android)$/);
    });

    it('is not needed', async () => {
      await button('Not now').click();
      await hasGone();
      expect(sentTo('/passkey/options').filter((body) => body.includes('add'))).toEqual([]);
    });

    it('can be tried again, unless there is one already', async () => {
      prompts.answers = [
        canceled,
        () => Promise.reject(new DOMException('no', 'InvalidStateError')),
      ];
      await button('Add a passkey').click();
      await soon(() => expect(taps()).toBe(1));
      await button('Add a passkey').click();
      await expect.element(page.getByText(/^This phone has a passkey for your/)).toBeVisible();
      await expect.element(button('Not now')).not.toBeInTheDocument();
      await button('Continue').click();
      await hasGone();
    });
  });

  it('is not asked for again when the sign-in is too long ago to add one', async () => {
    hasPasskey = true;
    await show();
    await signIn();
    await expect.element(heading("You're signed in")).toHaveFocus();
    says = [{ status: 403, json: { code: 'fresh_signin_required' } }];
    await button('Add a passkey').click();
    await expect.element(button('Continue')).toBeVisible();
    await expect.element(button('Add a passkey')).not.toBeInTheDocument();
    await expect.element(heading("You're signed in")).toHaveFocus();
    await button('Continue').click();
    await hasGone();
  });

  it('is not offered where the device cannot keep one', async () => {
    await show();
    await signIn();
    await hasGone();
  });
});

it('has the page stay while it says that somebody is in, though a sign-out was finished just now', async () => {
  const { held, letGo } = gate();
  world.before = async ({ path }) => {
    if (path !== '/api/auth/signout') return null;
    await held;
    return { kind: 'ok', body: {} };
  };
  setMarker();
  hasPasskey = true;
  const reload = vi.fn();
  app = world.tab({ reload });
  const started = app.start();
  const { unmount } = await screen();
  await signIn();
  letGo();
  await started;
  await expect.element(heading("You're signed in")).toBeVisible();
  // Longer than the page rests after the last thing that held it.
  await new Promise((done) => setTimeout(done, 2_000));
  expect(reload).not.toHaveBeenCalled();
  expect(isHeld('session')).toBe(true);
  await unmount();
  expect(isHeld('session')).toBe(false);
  await soon(() => expect(reload).toHaveBeenCalledOnce());
});

describe('a phone with changes that a guest left', () => {
  const [KIM, LAKE] = ['Kim Possible', 'Dinner at the lake'];
  const TITLE = '3 changes were made as a guest';
  /** The phone of a guest whose session has ended before three changes were sent. */
  async function left(): Promise<void> {
    world.session = GUEST;
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    app = await world.started();
    await world.pass(5_000);
    await world.network(false);
    await app.create(addSeat(1, seat(8), { name: KIM }));
    world.timers.clock.advance(3 * 24 * 60 * MINUTE);
    await app.create(addBill(2, [seat(1), seat(3)], { d: LAKE }));
    await app.create(addComment(3, uuid('thing', 2), LAKE));
    world.session = null;
    await world.network(true);
    await world.pass(60_000);
    expect(app).toMatchObject({ phase: 'signed_out', unsent: { keptGuest: 3 } });
  }
  const queue = async (): Promise<string[]> => (await app.store.outbox()).map(({ id }) => id);
  beforeEach(left);

  it('asks before anything is sent, and says how many and from when, and nothing else', async () => {
    const { container } = await screen();
    const first = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(
      (await app.store.outbox())[0]?.queuedAt,
    );
    await signIn();
    await expect.element(page.getByRole('heading', { name: TITLE })).toBeVisible();
    await expect.element(page.getByText(`The oldest is from ${first}.`)).toBeVisible();
    expect(web.sent).toEqual([]);
    const text = document.body.textContent + document.body.innerHTML;
    for (const name of [KIM, LAKE, 'Ana', 'Bruno', uuid('op', 1), G])
      expect(text).not.toContain(name);
    await listens();
    await expectNoAxe(container);
    expect(smallTargets(container)).toEqual([]);
    const actions = [...document.querySelectorAll('dialog[open] > .inside > .actions > button')];
    expect(actions.map((each) => each.textContent.trim())).toEqual([
      "Open a group's link instead",
      'Sign in and remove them',
    ]);
  });

  it('drops them only when the sign-in has worked, and never calls them unsent', async () => {
    await screen();
    const all = await queue();
    says = [{ status: 403, json: { code: 'account_deactivated' } }];
    await signIn();
    await listens();
    await button('Sign in and remove them').click();
    await expect.element(page.getByText(/^This account is turned off/)).toBeVisible();
    expect(await queue()).toEqual(all);
    // The person has decided, and is not asked twice.
    await signIn();
    await hasGone();
    expect(await queue()).toEqual([]);
    await world.pass(60_000);
    expect(app).toMatchObject({ discarded: 0, undropped: 0, identity: ANA });
    expect(world.sent).toEqual([]);
  });

  it('keeps them when the question is put away, and leads to the link of the group', async () => {
    await screen();
    await signIn();
    await listens();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect.element(page.getByRole('heading', { name: TITLE })).not.toBeInTheDocument();
    expect(web.sent).toEqual([]);
    expect(await queue()).toHaveLength(3);
    // What was typed is still there, because nothing was sent.
    await button('Sign in').click();
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(
      `${__PK_CONFIG__.origin}/g/${G}#${'k'.repeat(22)}`,
    );
    await listens();
    await button("Open a group's link instead").click();
    await soon(() => expect(go.mock.calls).toEqual([[`/g/${G}`]]));
    expect(web.sent).toEqual([]);
  });

  it('asks before a passkey too, and offers none below the field', async () => {
    const prompts = new FakePrompts();
    await screen();
    await button('Use a passkey').click();
    await expect.element(page.getByRole('heading', { name: TITLE })).toBeVisible();
    expect(prompts.asked).toEqual([]);
    expect(web.sent).toEqual([]);
    await listens();
    await button('Sign in and remove them').click();
    await hasGone();
    expect(await queue()).toEqual([]);
  });

  /** Writes one more change, as a tab that is as old as the session does. */
  async function more(n: number, change: Partial<OutboxItem> = {}): Promise<void> {
    const last = (await app.store.outbox()).at(-1);
    if (last === undefined) throw new Error('there is nothing');
    const id = uuid('op', n);
    // Nothing that is here already belongs to it.
    const op = addSeat(n, seat(n), { name: KIM });
    const item = { ...last, id, n: last.n + 1, op, ...change };
    await app.store.commit({ outboxPut: [item] });
  }

  it('says it in the words for one change', async () => {
    const [, ...others] = await queue();
    await app.store.commit({ outboxDel: others });
    await soon(() => expect(app.unsent.keptGuest).toBe(1));
    await screen();
    await signIn();
    await listens();
    await expect.element(page.getByText(/^It is from .* It will be removed if you/)).toBeVisible();
    await button('Sign in and remove it').click();
    await hasGone();
    expect(await queue()).toEqual([]);
  });

  it('asks whoever comes back to a page that was hidden, though somebody had agreed', async () => {
    await screen();
    says = [{ status: 403, json: { code: 'account_deactivated' } }];
    await signIn();
    await listens();
    await button('Sign in and remove them').click();
    await expect.element(page.getByText(/^This account is turned off/)).toBeVisible();
    hidePage();
    const { length } = tokens();
    await signIn();
    await expect.element(page.getByRole('heading', { name: TITLE })).toBeVisible();
    expect(tokens()).toHaveLength(length);
    expect(await queue()).toHaveLength(3);
  });

  it.each(['code', 'passkey'])(
    'asks again about what came to it after the question: %s',
    async (way) => {
      new FakePrompts();
      await screen();
      if (way === 'code') {
        await button('Use a recovery code').click();
        await field('Recovery code').fill(CODE);
        await button('Sign in').click();
      } else await button('Use a passkey').click();
      await listens();
      await more(9);
      await button('Sign in and remove them').click();
      await expect
        .element(page.getByRole('heading', { name: '4 changes were made as a guest' }))
        .toBeVisible();
      expect(sentTo('/recovery').concat(sentTo('/verify'))).toEqual([]);
      expect(await queue()).toHaveLength(4);
      await listens();
      await button('Sign in and remove them').click();
      await until(() => app.phase === 'ready');
      await world.quiet();
      expect(await queue()).toEqual([]);
      expect(app).toMatchObject({ discarded: 0, undropped: 0 });
    },
  );

  it('does not count what nobody or an account made, and leaves it there', async () => {
    await more(7, { by: { tag: null, account: null, seat: null }, reason: 'identity' });
    await more(8, { by: { ...ANA, seat: seat(1) }, reason: null });
    await screen();
    await signIn();
    await expect.element(page.getByRole('heading', { name: TITLE })).toBeVisible();
    await listens();
    await button('Sign in and remove them').click();
    await hasGone();
    await world.quiet();
    // That of the account is on its way, and that of nobody waits for a word of the person.
    expect(await queue()).toContain(uuid('op', 7));
    await soon(() => expect(world.sent).toContain(uuid('op', 8)));
    expect(app).toMatchObject({ discarded: 0, undropped: 0 });
  });
});

describe('a guest who is still in a group', () => {
  const TITLE = "2 changes on this phone haven't been sent";
  beforeEach(async () => {
    world.session = GUEST;
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    app = await world.started();
    await world.pass(5_000);
    world.before = syncsGet({ kind: 'offline' });
    await app.create(addSeat(1, seat(8), { name: 'Kim' }));
    await app.create(addSeat(2, seat(9), { name: 'Alex' }));
    await world.pass(5_000);
    world.before = () => null;
    // The wait after a round that did not work is over, and no other one has begun.
    world.timers.clock.advance(20 * MINUTE);
    expect(app.unsent.waiting).toBe(2);
  });
  const busy = syncsGet({ kind: 'problem', status: 409, code: 'busy', retryAfter: null } as never);

  it('has them sent before the sign-in, and is asked nothing', async () => {
    await screen();
    const before = world.syncs.length;
    const landed: unknown[] = [];
    const { answer } = web;
    web.answer = (r) => {
      if (r.url === '/api/auth/signin') landed.push(...world.server.landed.keys());
      return answer(r);
    };
    await signIn();
    await hasGone();
    // Both went with one request, and were there before anybody signed in.
    const ids = [uuid('op', 1), uuid('op', 2)];
    expect(landed).toEqual(expect.arrayContaining(ids));
    expect(world.syncs.slice(before).filter(({ ops }) => ops.length > 0)).toHaveLength(1);
    expect(app.discarded).toBe(0);
  });

  it('is asked when they cannot be sent, and can try that again', async () => {
    const { container } = await screen();
    world.before = busy;
    await signIn();
    await expect.element(page.getByRole('heading', { name: TITLE })).toBeVisible();
    expect(web.sent).toEqual([]);
    expect(document.querySelector('dialog[open]')?.textContent).not.toMatch(/Kim|Alex/);
    await listens();
    await expectNoAxe(container);
    world.timers.clock.advance(20 * MINUTE);
    await button('Try sending them again').click();
    await expect.element(page.getByText("That didn't work just now.")).toBeVisible();
    expect(web.sent).toEqual([]);
    world.before = () => null;
    world.timers.clock.advance(20 * MINUTE);
    await button('Try sending them again').click();
    await hasGone();
    expect(app.discarded).toBe(0);
  });

  it('hears in the question why they were not sent, and goes on from there', async () => {
    await screen();
    world.before = busy;
    await signIn();
    await listens();
    const sheet = page.getByRole('dialog');
    await world.network(false);
    await button('Try sending them again').click();
    await expect.element(sheet.getByText(/^Pitchkin can't be reached/)).toBeVisible();
    await expect.element(page.getByText("That didn't work just now.")).not.toBeInTheDocument();
    expect(document.querySelector('main .banner')).toBeNull();
    await world.network(true);
    world.before = () => null;
    world.timers.clock.advance(20 * MINUTE);
    // What was typed waits as well, so that nobody types it twice.
    await button('Try sending them again').click();
    await hasGone();
    expect(app.discarded).toBe(0);
  });

  it('is asked in the words for one change', async () => {
    await app.store.commit({ outboxDel: [uuid('op', 2)] });
    await soon(() => expect(app.unsent.waiting).toBe(1));
    await screen();
    world.before = busy;
    await signIn();
    await listens();
    await expect
      .element(page.getByText(/^If your account already has a name in the same group, it will/))
      .toBeVisible();
    await expect.element(button('Try sending it again')).toBeVisible();
  });

  it('is not asked again after putting the question away while they are sent', async () => {
    await screen();
    world.before = busy;
    await signIn();
    await listens();
    const { held, letGo } = gate();
    const before = world.syncs.length;
    world.before = async (r) => {
      await held;
      return busy(r);
    };
    world.timers.clock.advance(20 * MINUTE);
    await button('Try sending them again').click();
    await soon(() => expect(world.syncs.length).toBeGreaterThan(before));
    // It would do nothing now.
    await expect.element(button('Sign in anyway')).toBeDisabled();
    await page.getByRole('button', { name: 'Close' }).click();
    letGo();
    await expect.element(button('Sign in')).toBeEnabled();
    await pause();
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(web.sent).toEqual([]);
  });

  it('can sign in all the same, and what the account can send is sent', async () => {
    await screen();
    world.before = busy;
    await signIn();
    await listens();
    world.before = () => null;
    world.server.enter(G, `a:${ANA.account}`, seat(3));
    await button('Sign in anyway').click();
    await hasGone();
    expect(tokens()).toHaveLength(1);
    await world.pass(60_000);
    // The yes was to what may happen, and here it does not: the account has the name of the guest.
    const ids = [uuid('op', 1), uuid('op', 2)];
    expect([...world.server.landed.keys()]).toEqual(expect.arrayContaining(ids));
    expect(app).toMatchObject({ discarded: 0 });
  });

  it('is asked before a passkey too when the server refused the changes', async () => {
    const prompts = new FakePrompts();
    const items = await app.store.outbox();
    await app.store.commit({ outboxPut: items.map((item) => ({ ...item, reason: 'seat_cap' })) });
    await soon(() => expect(app.unsent).toMatchObject({ waiting: 0, blocked: 2 }));
    await screen();
    await button('Use a passkey').click();
    await expect.element(page.getByRole('heading', { name: TITLE })).toBeVisible();
    expect(prompts.asked).toEqual([]);
    // To send them again would only be refused again.
    await expect.element(button('Sign in anyway')).toBeVisible();
    await expect.element(page.getByText(/^Try sending/)).not.toBeInTheDocument();
  });

  it('is asked anew when the session ends after the yes', async () => {
    await screen();
    world.before = busy;
    await signIn('a wrong password');
    await listens();
    await button('Sign in anyway').click();
    await expect.element(page.getByText(WRONG)).toBeVisible();
    world.before = () => null;
    world.session = null;
    world.timers.clock.advance(20 * MINUTE);
    await world.pass(60_000);
    await soon(() => expect(app.phase).toBe('signed_out'));
    await signIn();
    const left = '2 changes were made as a guest';
    await expect.element(page.getByRole('heading', { name: left })).toBeVisible();
    expect(tokens()).toEqual([]);
  });

  it('keeps a recovery code when the screen is left while they are sent', async () => {
    const { unmount } = await screen();
    const before = world.syncs.length;
    const { held, letGo } = gate();
    world.before = async () => {
      await held;
      return null;
    };
    await button('Use a recovery code').click();
    await field('Recovery code').fill(CODE);
    await button('Sign in').click();
    await soon(() => expect(world.syncs.length).toBeGreaterThan(before));
    void unmount();
    letGo();
    await until(() => app.unsent.waiting === 0);
    await pause();
    expect(sentTo('/recovery')).toEqual([]);
    expect(app.identity).toEqual(GUEST);
  });

  it('is told to tap again when the prompt did not open after the wait', async () => {
    const prompts = new FakePrompts();
    prompts.answers = [canceled, () => PASSKEY];
    await screen();
    await button('Use a passkey').click();
    await expect
      .element(page.getByText('Your changes are sent. Tap again to go on.'))
      .toBeVisible();
    await button('Use a passkey').click();
    await hasGone();
  });
});

describe('somebody who is in already', () => {
  // The server says so only of another account: a second sign-in to the same one gets a new session.
  it.each(['password', 'passkey', 'code'])(
    'is told that it is another account when they come with a %s',
    async (way) => {
      const prompts = new FakePrompts();
      prompts.answers = [() => PASSKEY];
      await show();
      says = [{ status: 409, json: { code: 'already_signed_in' } }];
      // The phone has the cookie of Ana, and the app hears of her now.
      world.session = ANA;
      if (way === 'password') await signIn();
      else if (way === 'passkey') await button('Use a passkey').click();
      else {
        await button('Use a recovery code').click();
        await field('Recovery code').fill('ABCD-EFGH-JKLM-NPQR');
        await button('Sign in').click();
      }
      await expect.element(heading('This phone is signed in to another account')).toHaveFocus();
      await soon(() => expect(app.identity?.account).toBe(ANA.account));
      await pause();
      expect(go).not.toHaveBeenCalled();
      expect(document.querySelector('main input')).toBeNull();
      expect([...document.querySelectorAll('input')].map(({ value }) => value).join('')).toBe('');
      await button('Go to that account').click();
      await hasGone('/you');
    },
  );

  it('is not led back to the form by the step that they came with', async () => {
    app = await world.started();
    await screen('/g/one', undefined, steps);
    says = [{ status: 409, json: { code: 'already_signed_in' } }];
    world.session = ANA;
    await button('Use a recovery code').click();
    await soon(() => expect(isPlaced()).toBe(true));
    await field('Recovery code').fill('ABCD-EFGH-JKLM-NPQR');
    await button('Sign in').click();
    await expect.element(heading('This phone is signed in to another account')).toHaveFocus();
    await soon(() => expect(isPlaced()).toBe(false));
    await expect.element(heading('This phone is signed in to another account')).toBeVisible();
    address.state = {};
  });

  it('sees no screen to sign in', async () => {
    world.session = ANA;
    await show('/');
    await hasGone('/');
  });

  it('may be a guest, who can sign in', async () => {
    world.session = GUEST;
    await show();
    await pause();
    expect(go).not.toHaveBeenCalled();
  });

  it('is told once that their recovery codes were never shown', async () => {
    await show();
    const note = { by: 'password', invite: 'one', key: 'uid-1', account: null } as const;
    await app.settings.update(() => ({
      codesUnseen: [{ ...note, at: world.timers.clock.now() }],
    }));
    await signIn();
    await expect.element(page.getByText(/^You may not have your recovery codes/)).toBeVisible();
    // Whoever closes the page now hears it at the next start.
    expect((await app.settings.all()).codesUnseen).toHaveLength(1);
    await button('Continue').click();
    await hasGone();
    await soon(async () => expect((await app.settings.all()).codesUnseen).toEqual([]));
  });

  it('has no sign-up waiting on the phone any more', async () => {
    await show();
    const clear = vi.spyOn(app.signup, 'clear');
    await signIn();
    await hasGone();
    expect(clear).toHaveBeenCalled();
  });
});

describe('leaving the screen', () => {
  it('before the answer has the next start say that the codes were never shown', async () => {
    const { unmount } = await show();
    const note = { by: 'password', invite: 'one', key: 'uid-1', account: null } as const;
    const at = world.timers.clock.now();
    await app.settings.update(() => ({ codesUnseen: [{ ...note, at }] }));
    const { answer } = web;
    const { held, letGo } = gate();
    web.answer = async (r) => {
      const given = await answer(r);
      if (r.url === '/api/auth/signin') await held;
      return given;
    };
    await signIn();
    await soon(() => expect(tokens()).toHaveLength(1));
    void unmount();
    letGo();
    await until(() => app.phase === 'ready');
    await pause();
    expect((await app.settings.all()).codesUnseen).toHaveLength(1);
  });

  it('has a round find out who is here after an answer that was lost', async () => {
    const { unmount } = await show();
    says = [LOST];
    await signIn();
    await soon(() => expect(app.asking).toBe(true));
    await expect.element(button('Try again')).toBeVisible();
    // The request did its work.
    world.session = ANA;
    void unmount();
    await until(() => app.phase === 'ready');
    expect(app).toMatchObject({ identity: ANA, asking: false });
    expect(go).not.toHaveBeenCalled();
  });

  it('while the request is on its way leads nowhere, and the person is in', async () => {
    const { unmount } = await show();
    const { answer } = web;
    const { held, letGo } = gate();
    web.answer = async (r) => {
      const given = await answer(r);
      if (r.url === '/api/auth/signin') await held;
      return given;
    };
    await signIn();
    await soon(() => expect(tokens()).toHaveLength(1));
    void unmount();
    letGo();
    await until(() => app.phase === 'ready');
    await world.quiet();
    expect(go).not.toHaveBeenCalled();
  });

  it('before the password was looked at sends nothing to our server', async () => {
    const { unmount } = await show();
    const { answer } = web;
    const { held, letGo } = gate();
    web.answer = async (r) => {
      await held;
      return answer(r);
    };
    await signIn();
    await soon(() => expect(sentTo(':signInWithPassword')).toHaveLength(1));
    void unmount();
    letGo();
    await pause();
    expect(tokens()).toEqual([]);
    expect(app.phase).toBe('signed_out');
  });
});

it('sends the token of whoever typed the password', async () => {
  google.add('mom@example.com', 'another four words here', true);
  await show();
  await signIn('another four words here', 'mom@example.com');
  await hasGone();
  expect(tokens().map(subjectOf)).toEqual(['uid-2']);
});
