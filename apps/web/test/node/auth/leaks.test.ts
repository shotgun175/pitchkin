import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firebaseClient } from '../../../src/lib/auth/firebase';
import { PasswordSignIn, recoverySignIn } from '../../../src/lib/auth/signin';
import { PasswordSignup } from '../../../src/lib/auth/signup';
import { FakeSettings, FakeSignups } from './fakes';
import { CONFIG, FakeGoogle } from './google';
import { FakeWeb, type Answer, type Sent } from './web';

// Looks for the password, the tokens and the recovery codes in every request, in everything that is
// stored, in every answer that a screen gets, and in the console. Nothing here says where they may not
// be: each test says where they may, and everywhere else they are found.

const EMAIL = 'ana@example.com';
const PASSWORD = 'four words nobody knows';
/** What a recovery code of the answer and a typed one look like here. */
const CODES = ['new-code-1', 'new-code-2'];
const TYPED = 'typed-code';
const INPUT = {
  invite: { id: 'invite-1', secret: 'the-secret-of-the-link' },
  name: 'Ana',
  email: EMAIL,
  password: PASSWORD,
};
const HERE = { account: { id: 'a', name: 'Ana' }, fresh: true, me: { account: 'a', tag: 't' } };

const clock = testClock(TEST_EPOCH);
let web: FakeWeb;
let google: FakeGoogle;
let signups: FakeSignups;
let settings: FakeSettings;
let ours: Answer;
/** Everything that a screen, a store or the console got. */
let heard: string[];
/** Every token that the service gave out. */
let tokens: Set<string>;

beforeEach(() => {
  web = new FakeWeb().install();
  google = new FakeGoogle();
  signups = new FakeSignups();
  settings = new FakeSettings();
  heard = [];
  tokens = new Set();
  ours = { json: { ...HERE, codes: CODES } };
  web.answer = (r) => {
    const answer = google.answer(r);
    if (answer === null)
      return r.url === '/api/auth/pwned-range' ? { json: { range: null } } : ours;
    const { json = {} } = answer as { json?: Record<string, unknown> };
    for (const name of ['idToken', 'refreshToken', 'id_token', 'refresh_token'])
      if (typeof json[name] === 'string') tokens.add(json[name]);
    return answer;
  };
  for (const way of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, way).mockImplementation((...all) => void heard.push(all.join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ports = () => ({
  enter: (ask: () => Promise<never>) => ask(),
  firebase: firebaseClient(CONFIG, web.fetch),
  finishSignOut: () => Promise.resolve(true),
  state: () => signups,
  settings: () => settings,
  clock,
  locale: () => 'en',
  lock: { run: (_: string, fn: () => Promise<unknown>) => fn() },
});
const signup = (): PasswordSignup => new PasswordSignup(ports() as never);
const signin = (): PasswordSignIn => new PasswordSignIn(ports() as never);

/** Waits for an answer and keeps it as a screen would, with all that an error says. */
async function hear(answer: Promise<unknown>): Promise<void> {
  heard.push(
    await answer.then(
      (is) => JSON.stringify(is) ?? '',
      (e: unknown) => (e instanceof Error ? `${e.message} ${e.stack ?? ''}` : String(e)),
    ),
  );
}
/** Where a request went. */
const placeOf = ({ url }: Sent): string =>
  (url.split('?')[0] ?? '').replace(/^https:\/\/[^/]+/, '');
/** The places whose requests have a text anywhere, plain or encoded. */
function placesOf(text: string): string[] {
  const forms = [text, encodeURIComponent(text), new URLSearchParams({ text }).toString().slice(5)];
  const all = web.sent.filter((r) => {
    const whole = JSON.stringify([r.url, r.init, r.body]);
    return forms.some((form) => whole.includes(form));
  });
  return [...new Set(all.map(placeOf))].sort();
}
/** Everything that stayed on the phone or was shown. */
const kept = (): string => [...heard, ...signups.written, JSON.stringify(settings.now)].join('\n');

/** Checks that the tokens went to the service and to one place of ours, and stayed nowhere. */
function checkTokens(place: string): void {
  expect(tokens.size).toBeGreaterThan(2);
  for (const token of tokens) {
    expect(placesOf(token).filter((each) => !each.startsWith('/v1/'))).toEqual(
      token.startsWith('refresh:') || !placesOf(token).includes(place) ? [] : [place],
    );
    // The address of a request is written down in many places on its way.
    expect(web.sent.some(({ url }) => url.includes(token))).toBe(false);
    expect(kept()).not.toContain(token);
  }
}

describe('a sign-up', () => {
  it('sends the password to the sign-in service only, and keeps none of it', async () => {
    const first = signup();
    await hear(first.start(INPUT));
    await hear(first.tapped());
    google.confirm(EMAIL);
    // The app was closed meanwhile.
    const second = signup();
    await hear(second.resume());
    ours = { status: 503, json: { code: 'busy' } };
    await hear(second.tapped(PASSWORD));
    expect(placesOf(PASSWORD)).toEqual(['/v1/accounts:signInWithPassword', '/v1/accounts:signUp']);
    expect(web.sent.some(({ url }) => url.includes(PASSWORD.slice(0, 4)))).toBe(false);
    expect(kept()).not.toContain(PASSWORD);
    expect(JSON.stringify([first, second])).not.toContain(PASSWORD);
    expect(kept()).not.toContain(CODES[0]);

    ours = { json: { ...HERE, codes: CODES } };
    await hear(second.tapped());
    checkTokens('/api/auth/signup');
    // The codes are in the last answer, which the screen shows, and nowhere else.
    const { name } = HERE.account;
    expect(JSON.parse(heard.pop() ?? '')).toMatchObject({ at: 'done', codes: CODES, name });
    expect(kept()).not.toContain(CODES[0]);
    expect(JSON.stringify(second)).not.toMatch(/refresh:|new-code/);
  });

  it('that fails at every point says nothing of them', async () => {
    const said = `no ${PASSWORD}`;
    const bad: Answer[] = [
      new TypeError(said),
      { status: 400, json: { error: { message: said } } },
      { status: 400, json: { error: { message: `INVALID_LOGIN_CREDENTIALS : ${said}` } } },
      { status: 200, text: said },
    ];
    for (const answer of bad) {
      for (const call of ['signUp', 'sendOobCode', 'token', 'signInWithPassword']) {
        google = new FakeGoogle();
        google.instead = { [call]: answer };
        const one = signup();
        await hear(one.start(INPUT));
        google.confirm(EMAIL);
        ours = answer;
        await hear(one.tapped(PASSWORD));
        await hear(one.cancel());
      }
    }
    expect(heard).toHaveLength(48);
    expect(kept()).not.toContain('four words');
    for (const token of tokens) expect(kept()).not.toContain(token);
  });
});

describe('a sign-in', () => {
  it('sends the password to the sign-in service only, and keeps none of it', async () => {
    google.add(EMAIL, PASSWORD, true);
    const one = signin();
    ours = { status: 409, json: { code: 'busy' } };
    await hear(one.signIn(EMAIL, PASSWORD));
    ours = { json: HERE };
    await hear(one.again());
    await hear(one.signIn(EMAIL, `${PASSWORD}!`));
    await hear(one.signIn(EMAIL, PASSWORD));
    expect(placesOf(PASSWORD)).toEqual(['/v1/accounts:signInWithPassword']);
    expect(kept()).not.toContain(PASSWORD);
    expect(JSON.stringify(one)).not.toMatch(/four words|refresh:/);
    checkTokens('/api/auth/signin');
  });

  it('with a recovery code sends it once, and never as a part of the address', async () => {
    const letters = TYPED.replace('-', '');
    for (const answer of [
      { json: HERE },
      { status: 401, json: { code: 'code_invalid' } },
      new Error(TYPED),
    ]) {
      web.sent.length = 0;
      ours = answer;
      await hear(recoverySignIn(TYPED, ports().enter as never, 'en'));
      expect(web.sent.map((r) => [r.url, r.body])).toEqual([
        ['/api/auth/recovery', JSON.stringify({ code: letters, locale: 'en' })],
      ]);
    }
    expect(kept()).not.toMatch(/typed-?code/);
  });
});
