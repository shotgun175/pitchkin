import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../src/lib/app/app.svelte';
import { isApplePhone } from '../../src/lib/app/device';
import { DEFAULTS, type Settings } from '../../src/lib/db/settings';
import { keyFingerprint, PushNotices } from '../../src/lib/push/browser';
import type { Identity, Reply } from '../../src/lib/sync';
import { ANA } from '../node/sync/helpers/phone';
import { FakePush, KEY, NEXT_KEY } from './fixtures/fake-push';
import { asks, GUEST, joined, MOM, problem, World } from './app/tab';

const PATH = '/api/push/subscription';
const OK: Reply = { kind: 'ok', body: { ok: true } };
const ME = ANA.account ?? '';
/** What a request with a subscription looks like in the log. */
const put = (n: number): string =>
  `PUT {"endpoint":"https://push.example.com/${n}","keys":{"p256dh":"p","auth":"a"}}`;

let fake: FakePush;
let answer: Reply;
let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fake = new FakePush();
  answer = OK;
  warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

it('names a key as the server does', async () => {
  const bytes = Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : ((i - 1) * 4) & 255));
  expect(await keyFingerprint(bytes.buffer)).toBe('99regRLb9qnXoIv3');
});

describe('the notices of a phone', () => {
  let settings: Pick<Settings, 'notices' | 'pushFor'>;
  let me: Identity | null;
  let isOnline: boolean;
  let push: PushNotices;
  beforeEach(() => {
    settings = { notices: 'unasked', pushFor: null };
    me = ANA;
    isOnline = true;
    push = new PushNotices({
      browser: fake.browser,
      settings: () => ({
        all: () => Promise.resolve({ ...DEFAULTS, ...settings }),
        set: (patch) => {
          settings = { ...settings, ...patch };
          return Promise.resolve();
        },
      }),
      send: ({ method, path, body }) => {
        expect(path).toBe(PATH);
        fake.log.push(body === undefined ? method : `${method} ${JSON.stringify(body)}`);
        return Promise.resolve(answer);
      },
      who: () => me,
      isOnline: () => isOnline,
    });
  });
  const on = (pushFor = ME): void => {
    settings = { notices: 'on', pushFor };
    fake.permission = 'granted';
  };

  describe('turned on by a tap', () => {
    it('ask the person, subscribe, and tell the server', async () => {
      expect(push.isOn(settings)).toBe(false);
      expect(await push.turnOn(KEY)).toBe('on');
      expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
      expect(push.isOn(settings)).toBe(true);
      fake.permission = 'denied';
      expect(push.isOn(settings)).toBe(false);
    });

    it('ask before anything else is waited for, or the browser would not', async () => {
      const turning = push.turnOn(KEY);
      expect(fake.log).toEqual(['ask']);
      await turning;
    });

    it.each<[string, () => unknown, string, string[]]>([
      ['an iPhone tab', () => (fake.isAppleTab = true), 'install_first', []],
      ['a browser without them', () => (fake.permission = null), 'unsupported', []],
      ['a person who says no', () => (fake.answer = 'denied'), 'denied', ['ask']],
      ['a person who says nothing', () => (fake.answer = 'default'), 'dismissed', ['ask']],
      ['an app without its worker', () => (fake.hasWorker = false), 'unsupported', ['ask']],
      [
        'a browser that wants another tap',
        () => (fake.failure = new DOMException('', 'NotAllowedError')),
        'dismissed',
        ['ask', 'subscribe key'],
      ],
      [
        'a push service that refuses',
        () => (fake.failure = new DOMException('', 'AbortError')),
        'unsupported',
        ['ask', 'subscribe key'],
      ],
    ])('stay off for %s', async (_what, given, expected, log) => {
      given();
      expect(await push.turnOn(KEY)).toBe(expected);
      expect(fake.log).toEqual(log);
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
    });

    it('are kept without a network, whichever part of it failed', async () => {
      answer = { kind: 'offline' };
      expect(await push.turnOn(KEY)).toBe('offline');
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
      settings = { notices: 'unasked', pushFor: null };
      isOnline = false;
      fake.endpoint = null;
      fake.failure = new DOMException('', 'AbortError');
      expect(await push.turnOn(KEY)).toBe('offline');
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
    });

    it('wait for the key when the server has not said it yet', async () => {
      expect(await push.turnOn(null)).toBe('offline');
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
      expect(await push.settle(await fake.config(null))).toBe(true);
      expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
    });

    it.each([
      ['a guest in no group', problem(403, 'forbidden')],
      ['a server that is busy', problem(409, 'busy')],
      ['the limit of a day', problem(429, 'rate_limited')],
      ['a server that is down', { kind: 'blocked', status: 500 } as const],
    ])('stay on for %s', async (_what, reply) => {
      answer = reply;
      expect(await push.turnOn(KEY)).toBe('on');
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
    });

    it('are given up when the server never takes messages to this browser', async () => {
      answer = problem(400, 'invalid');
      expect(await push.turnOn(KEY)).toBe('unsupported');
      expect(fake.log).toEqual(['ask', 'subscribe key', put(1), 'unsubscribe']);
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
    });

    it.each([
      ['the last account', 'account-of-somebody', KEY],
      ['nobody knows whom', null, KEY],
      ['another key', ME, NEXT_KEY],
    ])('never use an address again that was for %s', async (_what, pushFor, key) => {
      settings = { notices: 'unasked', pushFor };
      fake.has(key);
      expect(await push.turnOn(KEY)).toBe('on');
      expect(fake.log).toEqual(['ask', 'unsubscribe', 'subscribe key', put(2)]);
    });

    it('keep the address that is theirs already', async () => {
      on();
      fake.has();
      expect(await push.turnOn(KEY)).toBe('on');
      expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
    });

    it('tell the server nothing when somebody else has come meanwhile', async () => {
      const { browser } = fake;
      const real = new PushNotices({
        ...push['p'],
        browser: {
          ...browser,
          manager: () => {
            me = MOM;
            return browser.manager();
          },
        },
      });
      await real.turnOn(KEY);
      expect(fake.log).toEqual(['ask', 'subscribe key']);
      expect(real.isOn(settings)).toBe(false);
    });
  });

  describe('turned off', () => {
    beforeEach(() => {
      on();
      fake.has();
    });

    it('tell the server first, which nothing else would tell', async () => {
      expect(await push.turnOff()).toBe(true);
      expect(fake.log).toEqual(['DELETE', 'unsubscribe']);
      expect(settings).toEqual({ notices: 'off', pushFor: ME });
      expect(push.isOn(settings)).toBe(false);
    });

    it('unsubscribe at once without a network, and tell the server later', async () => {
      const cfg = await fake.config(fake.endpoint);
      answer = { kind: 'offline' };
      expect(await push.turnOff()).toBe(false);
      expect(fake.log).toEqual(['DELETE', 'unsubscribe']);
      fake.log.length = 0;
      expect(await push.settle(cfg)).toBe(false);
      answer = OK;
      expect(await push.settle(cfg)).toBe(true);
      expect(fake.log).toEqual(['DELETE', 'DELETE']);
    });
  });

  describe('compared with the server', () => {
    it.each<[string, () => Promise<Parameters<PushNotices['settle']>[0]>, string[]]>([
      ['nothing when all is right', () => fake.config(fake.has()), []],
      [
        'one PUT with the same address when the session is a new one',
        () => (fake.has(), fake.config(null)),
        [put(1)],
      ],
      [
        'one PUT when the server has another address',
        () => (fake.has(), fake.config('https://push.example.com/old')),
        [put(1)],
      ],
      [
        'a new subscription for a new key',
        () => fake.config(fake.has(), NEXT_KEY),
        ['unsubscribe', 'subscribe next key', put(2)],
      ],
      [
        'a new subscription when the browser has lost it with the worker',
        () => fake.config('https://push.example.com/old'),
        ['subscribe key', put(1)],
      ],
      [
        'nothing when the browser does not say which key it has',
        () => ((fake.isSilent = true), fake.config(fake.has())),
        [],
      ],
      [
        'a DELETE when the permission was taken away',
        () => ((fake.permission = 'denied'), fake.config('https://push.example.com/old')),
        ['DELETE'],
      ],
      [
        'nothing when it was taken away and the server knows',
        () => ((fake.permission = 'default'), fake.config(null)),
        [],
      ],
    ])('need %s', async (_what, given, log) => {
      on();
      expect(await push.settle(await given())).toBe(true);
      expect(fake.log).toEqual(log);
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
    });

    it.each<[string, () => void]>([
      ['nobody chose anything', () => undefined],
      ['this is an iPhone tab, whatever it holds', () => (on(), (fake.isAppleTab = true))],
      ['the browser has none', () => (on(), (fake.permission = null))],
      ['nobody is here', () => (on(), (me = null))],
    ])('are left alone when %s, though the server has an address', async (_what, given) => {
      fake.permission = 'granted';
      fake.has();
      given();
      const cfg = await fake.config('https://push.example.com/old');
      expect(await push.settle(cfg)).toBe(true);
      expect(fake.log).toEqual([]);
    });

    it('are tried again when the worker is not there yet', async () => {
      on();
      fake.hasWorker = false;
      const cfg = await fake.config(null);
      expect(await push.settle(cfg)).toBe(false);
      fake.hasWorker = true;
      expect(await push.settle(cfg)).toBe(true);
      expect(fake.log).toEqual(['subscribe key', put(1)]);
    });

    it('show as off when the browser wants a tap, and the server lets go of the old address', async () => {
      on();
      fake.failure = new DOMException('', 'NotAllowedError');
      expect(await push.settle(await fake.config('https://push.example.com/old'))).toBe(true);
      expect(fake.log).toEqual(['subscribe key', 'DELETE']);
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
      on();
      fake.log.length = 0;
      await push.settle(await fake.config(null));
      expect(fake.log).toEqual(['subscribe key']);
    });

    it('stay on when the push service cannot be reached', async () => {
      on();
      fake.failure = new DOMException('', 'AbortError');
      await expect(push.settle(await fake.config(null))).rejects.toThrow();
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
    });

    it.each([
      ['on', 'guest'],
      ['off', 'account-of-somebody'],
      ['on', 'account-of-somebody'],
    ] as const)('go with the person they were for (%s, %s)', async (notices, pushFor) => {
      settings = { notices, pushFor };
      fake.permission = 'granted';
      fake.has();
      expect(push.isOn(settings)).toBe(false);
      expect(await push.settle(await fake.config(null))).toBe(true);
      expect(fake.log).toEqual(['unsubscribe']);
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
    });

    it('are for whoever is a guest here', async () => {
      on('guest');
      me = GUEST;
      fake.has();
      expect(await push.settle(await fake.config(null))).toBe(true);
      expect(fake.log).toEqual([put(1)]);
    });
  });

  it('say for the diagnostics what the browser has', async () => {
    expect(await push.state()).toEqual({ permission: 'default', fp: null });
    fake.has();
    expect(await push.state()).toEqual({ permission: 'default', fp: '99regRLb9qnXoIv3' });
    fake.permission = null;
    expect(await push.state()).toEqual({ permission: null, fp: null });
  });
});

describe('the running app', () => {
  let world: World;
  beforeEach(async () => {
    world = new World();
    world.server.config = await fake.config(null);
    world.before = ({ method, path, body }) => {
      if (path !== PATH) return null;
      fake.log.push(body === undefined ? method : `${method} ${JSON.stringify(body)}`);
      return world.isOnline ? answer : { kind: 'offline' };
    };
  });
  afterEach(() => world.end());
  const start = (): Promise<App> => world.started({ push: fake.browser });
  /** Waits until nothing is done about the subscription any more. */
  const settled = async (): Promise<void> => {
    await world.pass(5_000);
    await navigator.locks.request('pitchkin-push', () => undefined);
  };
  /** The app of a person whose notices are on, some time after the start. */
  async function withNotices(): Promise<App> {
    const app = await start();
    await settled();
    expect(await app.turnOnNotices()).toBe('on');
    fake.log.length = 0;
    return app;
  }

  it('asks nobody by itself, and nobody before it knows who is here', async () => {
    const app = await start();
    await settled();
    expect(fake.log).toEqual([]);
    world.session = null;
    await world.pass(31_000);
    await expect(app.turnOnNotices()).rejects.toThrow('not_ready');
    await expect(app.turnOffNotices()).rejects.toThrow('not_ready');
    expect(fake.log).toEqual([]);
  });

  it('looks at the subscription once after a start, and not at every round', async () => {
    const app = await withNotices();
    expect(app.hasNotices(await app.settings.all())).toBe(true);
    await world.pass(65_000);
    expect(fake.log).toEqual([]);
    await world.stop(app);
    answer = problem(429, 'rate_limited');
    await start();
    await settled();
    await world.pass(95_000);
    expect(fake.log).toEqual([put(1)]);
  });

  it('tells the server at the first round with a network what was chosen without one', async () => {
    const app = await start();
    await settled();
    world.isOnline = false;
    expect(await app.turnOnNotices()).toBe('offline');
    fake.log.length = 0;
    await world.network(true);
    await settled();
    await world.pass(65_000);
    expect(fake.log).toEqual([put(1)]);

    world.isOnline = false;
    await app.turnOffNotices();
    world.server.config = await fake.config('https://push.example.com/1');
    fake.log.length = 0;
    await world.network(true);
    await settled();
    expect(fake.log).toEqual(['DELETE']);
  });

  it('does nothing before the server has said what it knows of this session', async () => {
    await world.stop(await withNotices());
    const { before } = world;
    world.before = (r) => (r.path === PATH ? before(r) : problem(503, 'maintenance'));
    await start();
    await settled();
    expect(fake.log).toEqual([]);
    world.before = before;
    await world.pass(600_000);
    await settled();
    expect(fake.log).toEqual([put(1)]);
  });

  it('waits for the service worker, and subscribes at the next round after that', async () => {
    await world.stop(await withNotices());
    fake.endpoint = null;
    fake.hasWorker = false;
    await start();
    await settled();
    expect(fake.log).toEqual([]);
    fake.hasWorker = true;
    await world.pass(31_000);
    await settled();
    expect(fake.log).toEqual(['subscribe key', put(2)]);
  });

  it('asks anew when another account signs in, and never hands the address on', async () => {
    const app = await withNotices();
    world.session = null;
    await world.pass(31_000);
    expect(app.phase).toBe('signed_out');
    await app.enter(asks(world, MOM));
    await settled();
    expect(fake.log).toEqual(['unsubscribe']);
    expect(await app.settings.all()).toMatchObject({ notices: 'unasked', pushFor: null });
  });

  it('sends the same address once for the same account on a new device', async () => {
    const app = await withNotices();
    world.session = null;
    await world.pass(31_000);
    await app.enter(asks(world, { ...ANA, tag: 'tag-new-cookie-a' }));
    await settled();
    await world.pass(65_000);
    expect(fake.log).toEqual([put(1)]);
    expect(await app.settings.all()).toMatchObject({ notices: 'on', pushFor: ME });
  });

  it('lets a guest who signs in on the same device keep the notices', async () => {
    world.session = GUEST;
    const app = await withNotices();
    world.server.config = await fake.config(fake.endpoint);
    await app.enter(asks(world, { ...ANA, tag: GUEST.tag }));
    await settled();
    expect(fake.log).toEqual([]);
    expect(await app.settings.all()).toMatchObject({ notices: 'on', pushFor: ME });
  });

  it('lets them keep the notices also when only a round finds out who is here', async () => {
    world.session = GUEST;
    const app = await withNotices();
    world.server.config = await fake.config(fake.endpoint);
    await app.enter(() => {
      world.session = { ...ANA, tag: GUEST.tag };
      return Promise.resolve({ ok: false, code: 'offline' });
    });
    app.askWho();
    await settled();
    expect(app.identity?.account).toBe(ME);
    expect(fake.log).toEqual([]);
    expect(await app.settings.all()).toMatchObject({ notices: 'on', pushFor: ME });
  });

  it.each([
    ['a guest who gets a new device', GUEST, { ...ANA, tag: 'tag-new-cookie-a' }],
    ['an account whose device another one takes', ANA, { ...MOM, tag: ANA.tag }],
  ])('takes the notices away from %s', async (_what, first, next) => {
    world.session = first;
    const app = await withNotices();
    await app.enter(asks(world, next));
    await settled();
    expect(fake.log).toEqual(['unsubscribe']);
    expect(await app.settings.all()).toMatchObject({ notices: 'unasked', pushFor: null });
  });

  it('chooses nothing for a guest who signs in and was never asked', async () => {
    world.session = GUEST;
    const app = await start();
    await settled();
    await app.enter(asks(world, { ...ANA, tag: GUEST.tag }));
    await settled();
    expect(await app.settings.all()).toMatchObject({ notices: 'unasked', pushFor: null });
  });

  it('does not let an account have the notices of a guest whose session was over', async () => {
    world.session = GUEST;
    const app = await withNotices();
    world.session = null;
    await world.pass(31_000);
    await app.enter(asks(world, { ...ANA, tag: GUEST.tag }));
    await settled();
    expect(fake.log).toEqual(['unsubscribe']);
    expect(await app.settings.all()).toMatchObject({ notices: 'unasked', pushFor: null });
  });

  it('keeps the choice of a guest in no group, and sends it again after a join', async () => {
    world.session = GUEST;
    const app = await start();
    await settled();
    answer = problem(403, 'forbidden');
    expect(await app.turnOnNotices()).toBe('on');
    await world.pass(65_000);
    expect(await app.settings.all()).toMatchObject({ notices: 'on', pushFor: 'guest' });
    expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
    answer = OK;
    await app.enter(asks(world, GUEST, joined(GUEST)));
    await settled();
    expect(fake.log.slice(3)).toEqual([put(1)]);
  });

  it('goes on when the browser fails', async () => {
    const app = await withNotices();
    await world.stop(app);
    fake.endpoint = null;
    fake.failure = new DOMException('', 'AbortError');
    const next = await start();
    await settled();
    expect(next.phase).toBe('ready');
    expect(warned).toHaveBeenCalledWith('push_failed', {});
  });

  it('gives the diagnostics what the server says beside it', async () => {
    const app = await withNotices();
    expect(await app.pushState()).toEqual({
      permission: 'granted',
      fp: '99regRLb9qnXoIv3',
      server: world.server.config.push,
    });
  });
});

it.each([
  ['an iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/140', 5, true],
  ['an iPad that calls itself a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5, true],
  ['a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0, false],
  ['an Android phone', 'Mozilla/5.0 (Linux; Android 16; Pixel 9)', 5, false],
])('knows %s', (_what, userAgent, maxTouchPoints, expected) => {
  expect(isApplePhone({ userAgent, maxTouchPoints })).toBe(expected);
});
