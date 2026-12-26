import { ERROR_STATUS, type ErrorCode } from '@pitchkin/engine';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Enter } from '../../src/lib/auth/api';
import { errorKey, type AuthCode } from '../../src/lib/auth/errors';
import {
  endPasskeys,
  hasPlatformPasskey,
  passkeyAdd,
  passkeySignIn,
  passkeySignUp,
} from '../../src/lib/auth/passkey';
import type { UnseenCodes } from '../../src/lib/db/settings';
import { SYNC_LOCK } from '../../src/lib/sync';
import { FakeSettings } from '../node/auth/fakes';
import { FakeWeb, type Answer } from '../node/auth/web';
import type { App } from '../../src/lib/app/app.svelte';
import { clearMarker, hasMarker, PENDING, setMarker } from '../../src/lib/app/wipe';
import { World } from './app/tab';
import { until } from './db/names';

const HERE = { account: { id: 'a', name: 'Ana' }, fresh: true, me: { account: 'a', tag: 't' } };
const INVITE = { id: 'invite-1', secret: 'the-secret-of-the-link' };
/** What the phone notes of this sign-up while its codes were not seen. */
const NOTE: UnseenCodes = {
  by: 'passkey',
  invite: INVITE.id,
  key: 'cGFzc2tleQ',
  account: null,
  at: TEST_EPOCH,
};
const NOTED = [NOTE];
/** The same once the server has said whose it is. */
const OWNED = [{ ...NOTE, account: 'a' }];
/** One letter to the eye, of 25 bytes. */
const FAMILY = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466}';
const LOST = new TypeError('failed');
const NEW = {
  challenge: 'Y2hhbGxlbmdl',
  rp: { id: 'localhost', name: 'Pitchkin' },
  user: { id: 'dXNlcg', name: 'Ana', displayName: 'Ana' },
  pubKeyCredParams: [],
};

const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer;
/** What the browser gives after a face, a finger or a PIN. */
const PASSKEY = {
  id: 'cGFzc2tleQ',
  rawId: bytes('passkey'),
  type: 'public-key',
  authenticatorAttachment: 'platform',
  response: {
    clientDataJSON: bytes('client'),
    authenticatorData: bytes('data'),
    signature: bytes('signed'),
    userHandle: null,
    attestationObject: bytes('made'),
    getTransports: () => ['internal'],
  },
  getClientExtensionResults: () => ({}),
};
const JSON_OF = { id: PASSKEY.id, rawId: PASSKEY.id, type: PASSKEY.type };

type Ask = { signal: AbortSignal; mediation?: string; publicKey: { rpId?: string } };
/** The prompt of the browser: what it answers, in this order; the last one stays. */
let prompts: ((o: Ask) => unknown)[];
const prompt = vi.fn((o: Ask): Promise<unknown> => {
  const next = prompts.length > 1 ? prompts.shift() : prompts[0];
  return Promise.resolve(next?.(o));
});
const failsWith = (name: string) => () => Promise.reject(new DOMException('no', name));
/** A prompt that stays open until something ends it. */
const open = ({ signal }: Ask): Promise<never> =>
  new Promise((_, fail) => signal.addEventListener('abort', () => fail(signal.reason as Error)));

let web: FakeWeb;
/** What the server says to each verify, in this order; the last one stays. */
let says: Answer[];
let options: Answer;
let settings: FakeSettings;
let hasAutofill: boolean;
let isFree: boolean;
/** The passkeys that the phone was told to forget. */
let forgotten: unknown[];
let enter: Enter;

beforeEach(() => {
  prompts = [() => PASSKEY];
  prompt.mockClear();
  hasAutofill = true;
  isFree = true;
  forgotten = [];
  settings = new FakeSettings();
  enter = (ask) => ask();
  says = [{ json: HERE }];
  options = { json: { options: NEW } };
  web = new FakeWeb().install();
  web.answer = ({ url }) =>
    url.endsWith('/options')
      ? options
      : ((says.length > 1 ? says.shift() : says[0]) ?? new Error('no answer'));
  vi.stubGlobal(
    'PublicKeyCredential',
    Object.assign(() => undefined, {
      isConditionalMediationAvailable: () => Promise.resolve(hasAutofill),
      signalUnknownCredential: (which: unknown) => {
        forgotten.push(which);
        return Promise.resolve();
      },
    }),
  );
  Object.defineProperty(navigator, 'credentials', {
    value: { get: prompt, create: prompt },
    configurable: true,
  });
  document.body.innerHTML = '<input autocomplete="username webauthn" />';
});
afterEach(() => {
  endPasskeys();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'credentials');
  document.body.innerHTML = '';
});

const no = (code: ErrorCode): Answer => ({ status: 409, json: { code } });
const way = {
  enter: ((ask, ids) => enter(ask, ids)) as Enter,
  finishSignOut: () => Promise.resolve(isFree),
  settings: () => settings,
  clock: testClock(TEST_EPOCH),
};
const signIn = (autofill = false): ReturnType<typeof passkeySignIn> =>
  passkeySignIn({ autofill }, way);
const signUp = (name = 'Ana'): ReturnType<typeof passkeySignUp> => passkeySignUp(INVITE, name, way);
const add = (label = 'My phone'): ReturnType<typeof passkeyAdd> => passkeyAdd(label, way);
/** Ana's sign-in, sign-up and new passkey, each as a screen asks for it. */
const ALL = [() => signIn(), () => signUp(), () => add()];
const requests = (): unknown[] =>
  web.sent.map(({ url, body }) => [url, JSON.parse(body) as unknown]);
const verifies = (): number => web.sent.filter(({ url }) => url.endsWith('/verify')).length;
const failed = (code: string, text: AuthCode | null, unsure = false): object => ({
  ok: false,
  code,
  unsure: unsure ? 'passkey' : false,
  problem: text === null ? null : { key: errorKey(text) },
});

describe('two requests and one prompt', () => {
  it('sign in', async () => {
    expect(await signIn()).toEqual({ ok: true, body: HERE });
    expect(requests()).toEqual([
      ['/api/auth/passkey/options', { purpose: 'signin' }],
      [
        '/api/auth/passkey/verify',
        { purpose: 'signin', locale: 'en', response: expect.objectContaining(JSON_OF) },
      ],
    ]);
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0]?.[0].mediation).toBeUndefined();
  });

  it('sign up', async () => {
    const reply = { ...HERE, codes: ['one'] };
    says = [{ json: reply }];
    expect(await signUp()).toEqual({ ok: true, body: reply });
    const response: unknown = expect.objectContaining(JSON_OF);
    expect(requests()).toEqual([
      ['/api/auth/passkey/options', { purpose: 'signup', invite: INVITE }],
      [
        '/api/auth/passkey/verify',
        { purpose: 'signup', invite: INVITE, displayName: 'Ana', locale: 'en', response },
      ],
    ]);
    // Until the person has seen the codes.
    expect(settings.now.codesUnseen).toEqual(OWNED);
  });

  it('add a passkey', async () => {
    expect(await add()).toEqual({ ok: true, body: HERE });
    const response: unknown = expect.objectContaining(JSON_OF);
    expect(requests()).toEqual([
      ['/api/auth/passkey/options', { purpose: 'add' }],
      ['/api/auth/passkey/verify', { purpose: 'add', label: 'My phone', locale: 'en', response }],
    ]);
  });
});

describe('a prompt that gives nothing', () => {
  it.each<[string, string, AuthCode | null]>([
    ['NotAllowedError', 'cancelled', null],
    ['AbortError', 'cancelled', null],
    ['InvalidStateError', 'already', 'already'],
    ['NotSupportedError', 'unsupported', 'unsupported'],
    ['SecurityError', 'unsupported', 'unsupported'],
    ['ConstraintError', 'unsupported', 'unsupported'],
    ['UnknownError', 'passkey_invalid', 'passkey_invalid'],
  ])('with %s is %s', async (name, code, text) => {
    prompts = [failsWith(name)];
    for (const ceremony of ALL) expect(await ceremony()).toMatchObject(failed(code, text));
    expect(verifies()).toBe(0);
    expect(settings.now.codesUnseen).toEqual([]);
  });

  it('with nothing at all is not a success', async () => {
    prompts = [() => null];
    expect(await signIn()).toMatchObject(failed('passkey_invalid', 'passkey_invalid'));
  });

  it('is of no use when the page was left in that moment', async () => {
    prompts = [
      () => {
        endPasskeys();
        return PASSKEY;
      },
    ];
    for (const ceremony of ALL) expect(await ceremony()).toEqual(failed('cancelled', null));
    expect(verifies()).toBe(0);
  });

  it('is not opened where there are no passkeys, nor after a refusal', async () => {
    options = no('rate_limited');
    expect(await signIn()).toMatchObject(failed('rate_limited', 'rate_limited'));
    const { length } = web.sent;
    vi.stubGlobal('PublicKeyCredential', undefined);
    for (const ceremony of ALL)
      expect(await ceremony()).toMatchObject(failed('unsupported', 'unsupported'));
    expect(web.sent).toHaveLength(length);
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe('the answer of the server', () => {
  it.each<[Answer, string, [AuthCode, AuthCode, AuthCode], boolean]>([
    [LOST, 'offline', ['signin_unsure', 'signup_unsure', 'add_unsure'], true],
    [no('internal'), 'internal', ['signin_unsure', 'signup_unsure', 'add_unsure'], true],
    [no('busy'), 'busy', ['busy', 'busy', 'busy'], false],
  ])('%j is %s', async (answer, code, texts, unsure) => {
    says = [answer];
    for (const [i, ceremony] of ALL.entries()) {
      settings.now.codesUnseen = [];
      expect(await ceremony()).toMatchObject(failed(code, texts[i] ?? null, unsure));
      expect(settings.now.codesUnseen).toEqual(i === 1 && unsure ? NOTED : []);
    }
  });

  it('is not unsure when only the options were lost', async () => {
    options = LOST;
    for (const ceremony of ALL)
      expect(await ceremony()).toMatchObject(failed('offline', 'offline'));
    expect(settings.now.codesUnseen).toEqual([]);
  });

  it('that a sign-up was lost stays known when the invite is used now', async () => {
    says = [LOST];
    await signUp();
    options = no('invite_invalid');
    expect(await signUp()).toMatchObject(failed('invite_invalid', 'signup_unsure', true));
    options = { json: { options: NEW } };
    says = [no('invite_invalid')];
    expect(await signUp()).toMatchObject(failed('invite_invalid', 'signup_unsure', true));
    expect(settings.now.codesUnseen).toEqual(NOTED);
  });

  it('that the invite was used since the options leads to the new passkey', async () => {
    // Most likely it was this very request, which a network brought twice.
    says = [no('invite_invalid')];
    expect(await signUp()).toMatchObject(failed('invite_invalid', 'signup_unsure', true));
    expect(settings.now.codesUnseen).toEqual(NOTED);
    // Before a passkey was made there is nothing that could open an account.
    settings.now.codesUnseen = [];
    options = no('invite_invalid');
    expect(await signUp()).toMatchObject(failed('invite_invalid', 'invite_invalid'));
  });

  it('keeps the note of a sign-up as long as it keeps the passkey', async () => {
    for (const code of Object.keys(ERROR_STATUS) as ErrorCode[]) {
      settings.now.codesUnseen = [];
      forgotten = [];
      says = [no(code)];
      await signUp();
      expect(settings.now.codesUnseen, code).toEqual(forgotten.length === 0 ? NOTED : []);
    }
  });

  it('is lost when the app fails while the request is on its way', async () => {
    enter = async (ask) => {
      void ask();
      await until(() => verifies() === 1);
      throw new Error('the lock is gone');
    };
    web.answer = ({ url }) =>
      url.endsWith('/options') ? options : new Promise<Answer>(() => undefined);
    expect(await signUp()).toMatchObject(failed('offline', 'signup_unsure', true));
    expect(forgotten).toEqual([]);
    expect(settings.now.codesUnseen).toEqual(NOTED);
  });

  it('is not asked for when the phone cannot note that codes are on their way', async () => {
    settings.isFull = true;
    expect(await signUp()).toMatchObject(failed('busy', 'busy'));
    expect(verifies()).toBe(0);
  });

  it('is not unsure for a sign-up that is refused after a lost one', async () => {
    says = [LOST];
    await signUp();
    says = [no('busy')];
    expect(await signUp()).toMatchObject(failed('busy', 'busy'));
    expect(settings.now.codesUnseen).toEqual(NOTED);
  });

  it('is told as it is when the phone does not know of an earlier sign-up', async () => {
    settings.all = () => Promise.reject(new Error('gone'));
    says = [no('invite_invalid')];
    expect(await signUp()).toMatchObject(failed('invite_invalid', 'invite_invalid'));
  });

  it('leads to the password when an earlier sign-up by it may have used the invite', async () => {
    settings.now.codesUnseen = [{ ...NOTE, by: 'password', key: 'uid-1' }];
    options = no('invite_invalid');
    expect(await signUp()).toMatchObject({
      ...{ ok: false, code: 'invite_invalid', unsure: 'password' },
      problem: { key: errorKey('password_unsure') },
    });
    settings.now.codesUnseen = [{ ...NOTE, invite: 'invite-2' }];
    expect(await signUp()).toMatchObject(failed('invite_invalid', 'invite_invalid'));
  });

  it('that it took too long is told when the browser opens no second prompt', async () => {
    for (const autofill of [true, false]) {
      prompts = [() => PASSKEY, failsWith('NotAllowedError')];
      says = [no('challenge_invalid')];
      expect(await signIn(autofill)).toMatchObject(
        failed('challenge_invalid', 'challenge_invalid'),
      );
    }
  });

  it('that it took too long is not told to a page that was left', async () => {
    prompts = [() => PASSKEY, open];
    says = [no('challenge_invalid')];
    const waiting = signIn();
    await until(() => prompt.mock.calls.length === 2);
    endPasskeys();
    expect(await waiting).toEqual(failed('cancelled', null));
  });

  it('that it took too long asks nothing more when the page was left', async () => {
    const { answer } = web;
    web.answer = (r) => {
      if (!r.url.endsWith('/verify')) return answer(r);
      endPasskeys();
      return no('challenge_invalid');
    };
    expect(await signIn()).toMatchObject({ ok: false, code: 'challenge_invalid' });
    expect(web.sent).toHaveLength(2);
  });

  it('that it took too long asks once more, for a sign-in only', async () => {
    says = [no('challenge_invalid'), { json: HERE }];
    expect(await signIn()).toEqual({ ok: true, body: HERE });
    expect(web.sent).toHaveLength(4);
    says = [no('challenge_invalid')];
    expect(await signIn()).toMatchObject(failed('challenge_invalid', 'challenge_invalid'));
    expect(web.sent).toHaveLength(8);
    await add();
    await signUp();
    expect(web.sent).toHaveLength(12);
  });
});

describe('a name that the server would refuse', () => {
  it.each(['', ' \u200b ', 'x'.repeat(41), FAMILY.repeat(30)])(
    'is refused before a passkey is made: %j',
    async (name) => {
      for (const ceremony of [signUp, add])
        expect(await ceremony(name)).toMatchObject(failed('name_invalid', 'name_invalid'));
      expect(web.sent).toEqual([]);
      expect(prompt).not.toHaveBeenCalled();
    },
  );
});

describe('a passkey that was made for nothing', () => {
  const GONE = { rpId: 'localhost', credentialId: PASSKEY.id };

  // The tests of the server show that it gives none of these to a request that it has done already.
  it('is forgotten when the server cannot know it', async () => {
    for (const code of ['name_invalid', 'busy'] as const) {
      forgotten = [];
      says = [no(code)];
      await signUp();
      expect(forgotten).toEqual([GONE]);
    }
    forgotten = [];
    says = [no('name_invalid')];
    await add();
    expect(forgotten).toEqual([GONE]);
  });

  it.each<ErrorCode>(['busy', 'fresh_signin_required'])(
    'stays after %s when it was for an account that is there',
    async (code) => {
      says = [no(code)];
      await add();
      expect(forgotten).toEqual([]);
    },
  );

  // A network may bring a request twice, and then these are answers to the second one.
  it.each<[string, Answer]>([
    ['too many requests', no('rate_limited')],
    ['a service that does not answer', no('upstream_unavailable')],
    ['a lost answer', LOST],
    ['an internal error', no('internal')],
    ['an invite that was used, perhaps by this very passkey', no('invite_invalid')],
    ['a challenge that was used', no('challenge_invalid')],
    ['a passkey that is there', no('conflict')],
  ])('stays after %s', async (_, answer) => {
    says = [answer];
    await signUp();
    await add();
    expect(forgotten).toEqual([]);
  });

  it('stays after a success, and one that signed in stays always', async () => {
    await signUp();
    await add();
    says = [no('busy')];
    await signIn();
    expect(verifies()).toBe(3);
    expect(forgotten).toEqual([]);
  });

  it('is forgotten when the app let nobody in', async () => {
    enter = (() => Promise.resolve({ ok: false, code: 'signing_out' })) as unknown as Enter;
    await signUp();
    expect(forgotten).toEqual([GONE]);
  });

  it('holds the answer up for two seconds at most', async () => {
    says = [no('busy')];
    const never = { signalUnknownCredential: () => new Promise(() => undefined) };
    vi.stubGlobal(
      'PublicKeyCredential',
      Object.assign(() => undefined, never),
    );
    const late = new Promise((done) => setTimeout(() => done('late'), 3_500));
    expect(await Promise.race([signUp(), late])).toMatchObject(failed('busy', 'busy'));
  });

  it('changes nothing where the browser cannot forget one', async () => {
    says = [no('busy')];
    const fails = { signalUnknownCredential: () => Promise.reject(new Error('no')) };
    for (const can of [{}, fails]) {
      vi.stubGlobal(
        'PublicKeyCredential',
        Object.assign(() => undefined, can),
      );
      expect(await signUp()).toMatchObject(failed('busy', 'busy'));
    }
  });
});

describe('while a sign-out waits', () => {
  it('nothing is asked of the server or of the person', async () => {
    isFree = false;
    for (const ceremony of ALL)
      expect(await ceremony()).toMatchObject(failed('signing_out', 'signing_out'));
    expect(await signIn(true)).toEqual(failed('signing_out', null));
    expect(web.sent).toEqual([]);
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe('a sign-out that is finished by the tap', () => {
  beforeEach(() => void setMarker());
  afterEach(clearMarker);
  const here = {
    ...way,
    finishSignOut: () => {
      clearMarker();
      return Promise.resolve(true);
    },
  };
  const now = failed('cancelled', 'signed_out_now');

  it('is told of when the browser does not count the tap any more', async () => {
    prompts = [failsWith('NotAllowedError')];
    expect(await passkeySignIn({ autofill: false }, here)).toMatchObject(now);
    // The next tap has nothing to wait for, and a prompt that is closed then needs no word.
    expect(await passkeySignIn({ autofill: false }, here)).toEqual(failed('cancelled', null));
    setMarker();
    expect(await passkeySignUp(INVITE, 'Ana', here)).toMatchObject(now);
    expect(await passkeySignUp(INVITE, 'Ana', here)).toEqual(failed('cancelled', null));
  });

  it('is not told of below a field, or to a page that was left', async () => {
    prompts = [failsWith('NotAllowedError'), open];
    expect(await passkeySignIn({ autofill: true }, here)).toEqual(failed('cancelled', null));
    setMarker();
    const waiting = passkeySignIn({ autofill: false }, here);
    await until(() => prompt.mock.calls.length === 2);
    endPasskeys();
    expect(await waiting).toEqual(failed('cancelled', null));
  });
});

describe('the tap', () => {
  it('has nothing to wait for before the options are asked for', async () => {
    // A database that never answers, as the slowest of all.
    settings.all = () => new Promise(() => undefined);
    settings.update = () => new Promise(() => undefined);
    for (const [n, ceremony] of ALL.entries()) {
      void ceremony();
      // Only what is ready goes on here; a browser gives nobody else a turn.
      for (let i = 0; i < 30; i += 1) await Promise.resolve();
      expect(web.sent.filter(({ url }) => url.endsWith('/options'))).toHaveLength(n + 1);
    }
  });
});

describe('a passkey of a sign-up whose answer was lost', () => {
  it('says whose it was when it signs in', async () => {
    says = [LOST, { json: HERE }];
    await signUp();
    const other = { ...NOTE, key: 'another' };
    settings.now.codesUnseen.push(other);
    expect(settings.now.codesUnseen).toEqual([NOTE, other]);
    await signIn();
    expect(settings.now.codesUnseen).toEqual([...OWNED, other]);
  });
});

describe('autofill', () => {
  it('waits below the field, and gives way to the button', async () => {
    prompts = [open, () => PASSKEY];
    const waiting = signIn(true);
    await until(() => prompt.mock.calls.length === 1);
    expect(prompt.mock.calls[0]?.[0].mediation).toBe('conditional');
    expect(await signIn()).toEqual({ ok: true, body: HERE });
    expect(await waiting).toEqual(failed('cancelled', null));
    expect(web.sent.map(({ url }) => url.split('/').at(-1))).toEqual([
      'options',
      'options',
      'verify',
    ]);
  });

  it('opens no prompt when the button was faster than its options', async () => {
    let answer: (a: Answer) => void = () => undefined;
    const slow = new Promise<Answer>((done) => (answer = done));
    const { answer: usual } = web;
    web.answer = (r) => (web.sent.length === 1 ? slow : usual(r));
    const waiting = signIn(true);
    await until(() => web.sent.length === 1);
    expect(await signIn()).toEqual({ ok: true, body: HERE });
    answer(options);
    expect(await waiting).toEqual(failed('cancelled', null));
    expect(prompt).toHaveBeenCalledOnce();
  });

  it('ends when the page is left', async () => {
    prompts = [open];
    const waiting = signIn(true);
    await until(() => prompt.mock.calls.length === 1);
    endPasskeys();
    expect(await waiting).toEqual(failed('cancelled', null));
  });

  it('asks the server nothing when the page is left at once', async () => {
    const waiting = signIn(true);
    endPasskeys();
    expect(await waiting).toEqual(failed('cancelled', null));
    expect(web.sent).toEqual([]);
  });

  it('asks the server nothing where the browser has none', async () => {
    hasAutofill = false;
    expect(await signIn(true)).toEqual(failed('unsupported', null));
    expect(web.sent).toEqual([]);
  });

  it('says nothing before the person did anything', async () => {
    options = LOST;
    expect(await signIn(true)).toEqual(failed('offline', null));
    options = { json: { options: NEW } };
    prompts = [failsWith('UnknownError')];
    expect(await signIn(true)).toEqual(failed('passkey_invalid', null));
    prompts = [() => PASSKEY];
    says = [no('busy')];
    expect(await signIn(true)).toMatchObject(failed('busy', 'busy'));
  });

  it('opens the prompt with new options after a passkey that came too late', async () => {
    says = [no('challenge_invalid'), { json: HERE }];
    expect(await signIn(true)).toEqual({ ok: true, body: HERE });
    expect(prompt.mock.calls.map(([o]) => o.mediation)).toEqual(['conditional', undefined]);
  });
});

describe('in the running app', () => {
  let world: World;
  beforeEach(() => {
    world = new World();
    world.session = null;
  });
  afterEach(async () => {
    localStorage.removeItem(PENDING);
    await world.end();
  });
  const wayOf = (app: App) => ({
    enter: ((ask, ids) => app.enter(ask, ids)) as Enter,
    finishSignOut: () => app.finishSignOut(),
    settings: () => app.settings,
    clock: world.timers.clock,
  });

  it('a sign-out that waits is finished before the options are asked for', async () => {
    world.isOnline = false;
    setMarker();
    const app = await world.started();
    const signUpHere = () => passkeySignUp(INVITE, 'Ben', wayOf(app));
    expect(await signUpHere()).toMatchObject(failed('signing_out', 'signing_out'));
    expect(web.sent).toEqual([]);

    // The network is back. Until the sign-out is over the server takes this phone for the last person's.
    world.isOnline = true;
    world.before = ({ path }) => (path === '/api/auth/signout' ? { kind: 'ok', body: {} } : null);
    const { answer } = web;
    web.answer = (r) => (hasMarker() ? no('already_signed_in') : answer(r));
    says = [{ json: { ...HERE, codes: ['one'] } }];
    expect(await signUpHere()).toMatchObject({ ok: true });
    expect((await app.settings.all()).codesUnseen).toMatchObject([
      { key: PASSKEY.id, account: 'a' },
    ]);
    await world.quiet();
  });

  it('that is broken has an answer too', async () => {
    const app = await world.started();
    app.close();
    for (const ceremony of [
      () => passkeySignIn({ autofill: false }, wayOf(app)),
      () => passkeySignUp(INVITE, 'Ana', wayOf(app)),
      () => passkeyAdd('My phone', wayOf(app)),
    ])
      expect(await ceremony()).toMatchObject({ ok: false, problem: { key: errorKey('busy') } });
    expect(verifies()).toBe(0);
  });

  it('the lock is free while the prompt is open, and held during the verify', async () => {
    const app = await world.started();
    const isHeld = async (): Promise<boolean> =>
      ((await navigator.locks.query()).held ?? []).some(({ name }) => name === SYNC_LOCK);
    const seen: [string, boolean][] = [];
    prompts = [
      async () => {
        seen.push(['prompt', await isHeld()]);
        return PASSKEY;
      },
    ];
    const { answer } = web;
    web.answer = async (r) => {
      seen.push([r.url.split('/').at(-1) ?? '', await isHeld()]);
      return answer(r);
    };
    expect(await passkeySignIn({ autofill: false }, wayOf(app))).toEqual({
      ok: true,
      body: HERE,
    });
    expect(seen).toEqual([
      ['options', false],
      ['prompt', false],
      ['verify', true],
    ]);
  });
});

describe('a phone with a passkey of its own', () => {
  type Can = { userVerifyingPlatformAuthenticator?: boolean };
  const stub = (more: object): void => {
    vi.stubGlobal(
      'PublicKeyCredential',
      Object.assign(() => undefined, more),
    );
  };
  const can = (is: Can) => ({ getClientCapabilities: () => Promise.resolve(is) });
  const older = (is: boolean) => ({
    isUserVerifyingPlatformAuthenticatorAvailable: () => Promise.resolve(is),
  });
  const fails = () => Promise.reject(new Error('no'));

  it.each<[string, object, boolean]>([
    ['says so', { ...can({ userVerifyingPlatformAuthenticator: true }), ...older(false) }, true],
    ['says no', { ...can({ userVerifyingPlatformAuthenticator: false }), ...older(true) }, false],
    ['says nothing, but in the older way', { ...can({}), ...older(true) }, true],
    ['knows only the older way', older(true), true],
    ['fails, but not in the older way', { getClientCapabilities: fails, ...older(true) }, true],
    ['fails', { isUserVerifyingPlatformAuthenticatorAvailable: fails }, false],
    ['knows neither', {}, false],
  ])('%s', async (_, more, is) => {
    stub(more);
    expect(await hasPlatformPasskey()).toBe(is);
  });

  it('is none where there are no passkeys', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    expect(await hasPlatformPasskey()).toBe(false);
  });
});
