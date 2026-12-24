import type { ErrorCode } from '@pitchkin/engine';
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
import { SYNC_LOCK } from '../../src/lib/sync';
import { FakeSettings } from '../node/auth/fakes';
import { FakeWeb, type Answer } from '../node/auth/web';
import { World } from './app/tab';
import { until } from './db/names';

const HERE = { account: { id: 'a', name: 'Ana' }, fresh: true, me: { account: 'a', tag: 't' } };
const INVITE = { id: 'invite-1', secret: 'the-secret-of-the-link' };
/** What the phone notes of this sign-up while its codes were not seen. */
const NOTED = [{ by: 'passkey', invite: INVITE.id }];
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
let enter: Enter;

beforeEach(() => {
  prompts = [() => PASSKEY];
  prompt.mockClear();
  hasAutofill = true;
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
  finishSignOut: () => Promise.resolve(true),
  settings: () => settings,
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
  unsure,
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
    expect(settings.now.codesUnseen).toEqual(NOTED);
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
    settings.now.codesUnseen = [];
    expect(await signUp()).toMatchObject(failed('invite_invalid', 'invite_invalid'));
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

  it('is not asked for when the phone does not know whether codes were seen', async () => {
    settings.all = () => Promise.reject(new Error('gone'));
    expect(await signUp()).toMatchObject(failed('busy', 'busy'));
    expect(verifies()).toBe(0);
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
  afterEach(() => world.end());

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
    expect(
      await passkeySignIn(
        { autofill: false },
        { ...way, enter: (ask, ids) => app.enter(ask, ids) },
      ),
    ).toEqual({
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
