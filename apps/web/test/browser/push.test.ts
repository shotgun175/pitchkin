import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../src/lib/app/app.svelte';
import { isApplePhone, sharesSignIn } from '../../src/lib/app/device';
import { leftovers } from '../../src/lib/app/wipe';
import { DEFAULTS, type Settings } from '../../src/lib/db/settings';
import { keyFingerprint, PushNotices } from '../../src/lib/push/browser';
import type { Identity, Reply } from '../../src/lib/sync';
import { ANA } from '../node/sync/helpers/phone';
import { addBill } from '../node/sync/helpers/make';
import { deleteDatabase, until } from './db/names';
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
  /** What the server takes its time for. */
  let slow: Promise<unknown>;
  beforeEach(() => {
    settings = { notices: 'unasked', pushFor: null };
    me = ANA;
    isOnline = true;
    slow = Promise.resolve();
    push = tab();
  });
  /** The notices as another tab of the phone has them. */
  const tab = (): PushNotices =>
    new PushNotices({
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
        return slow.then(() => answer);
      },
      who: () => me,
      isOnline: () => isOnline,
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

    it('say nothing of a network when somebody else came before the answer', async () => {
      push.isDue = false;
      answer = { kind: 'ended' };
      expect(await push.turnOn(KEY)).toBe('dismissed');
      expect(push.isDue).toBe(false);
    });

    it('wait for the key when the server has not said it yet', async () => {
      push.isDue = false;
      expect(await push.turnOn(null)).toBe('offline');
      expect(push.isDue).toBe(true);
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

    it.each<[string, Reply, boolean]>([
      ['took them', OK, false],
      ['lets no guest without a group', problem(403, 'forbidden'), false],
      ['was busy', problem(409, 'busy'), false],
      ['had enough for a day', problem(429, 'rate_limited'), false],
      ['is out of reach', { kind: 'offline' }, true],
      ['is down', { kind: 'blocked', status: 500 }, true],
      ['has a fault', problem(500, 'internal'), true],
      ['is in maintenance', problem(503, 'maintenance'), true],
    ])('are to be told to a server that %s', async (_what, reply, isDue) => {
      const cfg = await fake.config(null);
      answer = reply;
      push.isDue = false;
      await push.turnOn(KEY);
      expect(push.isDue).toBe(isDue);
      expect(await push.settle(cfg)).toBe(!isDue);
      push.isDue = false;
      expect(await push.turnOff()).toBe(!isDue);
      expect(push.isDue).toBe(isDue);
    });

    it('are given up when the server never takes messages to this browser', async () => {
      answer = problem(400, 'invalid');
      expect(await push.turnOn(KEY)).toBe('unsupported');
      // The server may hold an older address, and nobody has asked it.
      expect(fake.log).toEqual(['ask', 'subscribe key', put(1), 'unsubscribe', 'DELETE']);
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
    });

    it('are given up also when the browser cannot end what the server refused', async () => {
      answer = problem(400, 'invalid');
      fake.stuck = new DOMException('', 'AbortError');
      expect(await push.turnOn(KEY)).toBe('unsupported');
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
    });

    it('come on for the next person also when the old notices cannot be closed', async () => {
      on('account-of-somebody');
      fake.has();
      const { browser } = fake;
      push['p'].browser = { ...browser, clear: () => Promise.reject(new Error('no')) };
      expect(await push.turnOn(KEY)).toBe('on');
      expect(fake.log).toEqual(['ask', 'unsubscribe', 'subscribe key', put(2)]);
    });

    it('are given up as well when the server cannot be told of the older address', async () => {
      const { send } = push['p'];
      push['p'].send = async (r) => {
        const reply = await send(r);
        return r.method === 'PUT' ? problem(400, 'invalid') : reply;
      };
      answer = { kind: 'offline' };
      push.isDue = false;
      expect(await push.turnOn(KEY)).toBe('unsupported');
      expect(push.isDue).toBe(true);
      expect(push.isOn(settings)).toBe(false);
      answer = OK;
      expect(await push.settle(await fake.config('https://push.example.com/old'))).toBe(true);
      expect(fake.log.slice(3)).toEqual(['unsubscribe', 'DELETE', 'DELETE']);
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

    it('never use the address of the last person, also when the key is not known yet', async () => {
      on('account-of-somebody');
      fake.has();
      fake.shown = 2;
      expect(await push.turnOn(null)).toBe('offline');
      expect(fake.log).toEqual(['ask', 'unsubscribe']);
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
      expect(fake.shown).toBe(0);
      await push.settle(await fake.config(null));
      expect(fake.log.slice(2)).toEqual(['subscribe key', put(2)]);
    });

    it.each([
      ['no network', false, KEY, 'not_yet'],
      ['no network and no key', false, null, 'not_yet'],
      ['a browser that fails', true, KEY, 'unsupported'],
    ])(
      'choose nothing while the address of the last person cannot be ended: %s',
      async (_what, hasNetwork, key, expected) => {
        on('account-of-somebody');
        fake.has();
        fake.stuck = new DOMException('', 'AbortError');
        isOnline = hasNetwork;
        push.isDue = false;
        expect(await push.turnOn(key)).toBe(expected);
        expect(fake.log).toEqual(['ask']);
        expect(settings).toEqual({ notices: 'on', pushFor: 'account-of-somebody' });
        expect(push.isOn(settings)).toBe(false);
        // The next round tries to end it.
        expect(push.isDue).toBe(true);
      },
    );

    it('keep the address that is theirs already', async () => {
      on();
      fake.has();
      expect(await push.turnOn(KEY)).toBe('on');
      expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
    });

    it.each([
      ['somebody else', MOM],
      ['the same account on a new device', { ...ANA, tag: 'tag-new-cookie-a' }],
      ['another account on the same device', { ...MOM, tag: ANA.tag }],
    ])('tell the server nothing when %s has come meanwhile', async (_what, next) => {
      const { browser } = fake;
      const real = new PushNotices({
        ...push['p'],
        browser: {
          ...browser,
          manager: () => {
            me = next;
            return browser.manager();
          },
        },
      });
      expect(await real.turnOn(KEY)).toBe('dismissed');
      expect(fake.log).toEqual(['ask', 'subscribe key']);
      expect(settings.pushFor).toBe(ME);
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

    it('do not make the address of the last person theirs', async () => {
      on('account-of-somebody');
      fake.stuck = new DOMException('', 'AbortError');
      push.isDue = false;
      expect(await push.turnOff()).toBe(false);
      expect(push.isDue).toBe(true);
      expect(fake.log).toEqual([]);
      expect(settings).toEqual({ notices: 'on', pushFor: 'account-of-somebody' });
      fake.stuck = null;
      expect(await push.turnOff()).toBe(true);
      expect(fake.log).toEqual(['unsubscribe', 'DELETE']);
      expect(settings).toEqual({ notices: 'off', pushFor: ME });
    });

    it('are told to the server later also when the browser fails without a network', async () => {
      const cfg = await fake.config(fake.endpoint);
      answer = { kind: 'offline' };
      fake.stuck = new DOMException('', 'AbortError');
      push.isDue = false;
      await expect(push.turnOff()).rejects.toThrow();
      expect(push.isDue).toBe(true);
      answer = OK;
      expect(await push.settle(cfg)).toBe(true);
      expect(fake.log).toEqual(['DELETE', 'DELETE']);
      expect(settings.notices).toBe('off');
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

  describe('after what the server said before a choice', () => {
    it('send nothing twice, and look again after its next word', async () => {
      const { choices } = push;
      const before = await fake.config(null);
      await push.turnOn(KEY);
      expect(await push.settle(before, choices)).toBe(false);
      expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
      const after = push.choices;
      const now = await fake.config(fake.endpoint);
      await push.turnOff();
      expect(await push.settle(now, after)).toBe(false);
      expect(fake.log.slice(3)).toEqual(['DELETE', 'unsubscribe']);
      expect(await push.settle(await fake.config(null), push.choices)).toBe(true);
      expect(fake.log).toHaveLength(5);
    });
  });

  it('send nothing twice after what the server said while it was being told', async () => {
    let go = (): void => undefined;
    slow = new Promise<void>((done) => (go = done));
    const turning = push.turnOn(KEY);
    await until(() => fake.log.includes(put(1)));
    // A round that begins now can still be answered from before.
    const { choices } = push;
    const looking = push.settle(await fake.config(null), choices);
    go();
    await turning;
    expect(await looking).toBe(false);
    expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
  });

  describe('in two tabs', () => {
    /** Has the server answer only when it is told to, and writes that down. */
    const late = (): (() => void) => {
      let go = (): void => undefined;
      slow = new Promise<void>((done) => (go = done)).then(() => fake.log.push('answer'));
      return go;
    };
    /** Waits until something is in the log, and a while longer. */
    const logged = async (what: string): Promise<void> => {
      await until(() => fake.log.includes(what));
      await new Promise((done) => setTimeout(done, 50));
    };

    it('are not turned off in the middle of a look at them', async () => {
      on();
      fake.has();
      const go = late();
      const looking = push.settle(await fake.config(null));
      await logged(put(1));
      const turning = tab().turnOff();
      await new Promise((done) => setTimeout(done, 50));
      go();
      await Promise.all([looking, turning]);
      expect(fake.log).toEqual([put(1), 'answer', 'DELETE', 'unsubscribe']);
      expect(settings.notices).toBe('off');
    });

    it('are not turned on in the middle of a look at them', async () => {
      on();
      fake.has();
      const go = late();
      const turning = push.turnOn(KEY);
      await logged(put(1));
      const looking = tab().settle(await fake.config(null, NEXT_KEY));
      await new Promise((done) => setTimeout(done, 50));
      go();
      await Promise.all([looking, turning]);
      expect(fake.log).toEqual([
        'ask',
        'subscribe key',
        put(1),
        'answer',
        'unsubscribe',
        'subscribe next key',
        put(2),
      ]);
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

    it('tell the server of a lost address until it has heard', async () => {
      on();
      fake.failure = new DOMException('', 'NotAllowedError');
      const cfg = await fake.config(fake.has(), NEXT_KEY);
      answer = { kind: 'offline' };
      expect(await push.settle(cfg)).toBe(false);
      expect(push.isOn(settings)).toBe(false);
      expect(await push.settle(cfg)).toBe(false);
      answer = OK;
      expect(await push.settle(cfg)).toBe(true);
      expect(fake.log).toEqual(['unsubscribe', 'subscribe next key', 'DELETE', 'DELETE', 'DELETE']);
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
      expect(await push.settle(cfg)).toBe(true);
      expect(fake.log).toHaveLength(5);
    });

    it.each([
      ['has an older one', 'https://push.example.com/old', ['DELETE']],
      ['has none', null, []],
    ])('give up an address that the server never takes, when it %s', async (_what, old, more) => {
      on();
      answer = problem(400, 'invalid');
      await push.settle(await fake.config(old));
      expect(fake.log).toEqual(['subscribe key', put(1), 'unsubscribe', ...more]);
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
    });

    it('stay on when the push service cannot be reached', async () => {
      on();
      fake.failure = new DOMException('', 'AbortError');
      await expect(push.settle(await fake.config(null))).rejects.toThrow();
      expect(settings).toEqual({ notices: 'on', pushFor: ME });
    });

    it.each([
      ['on', `guest:${GUEST.tag}`],
      ['on', 'guest:tag-of-another-guest'],
      ['off', 'account-of-somebody'],
      ['on', 'account-of-somebody'],
    ] as const)('go with the person they were for (%s, %s)', async (notices, pushFor) => {
      settings = { notices, pushFor };
      fake.permission = 'granted';
      fake.has();
      fake.shown = 2;
      expect(push.isOn(settings)).toBe(false);
      const cfg = await fake.config(null);
      // Whose they were has to be known until their address is gone.
      fake.stuck = new DOMException('', 'AbortError');
      expect(await push.settle(cfg)).toBe(false);
      expect(settings).toEqual({ notices, pushFor });
      expect(fake.shown).toBe(0);
      fake.stuck = null;
      fake.shown = 1;
      expect(await push.settle(cfg)).toBe(true);
      expect(fake.log).toEqual(['unsubscribe']);
      expect(settings).toEqual({ notices: 'unasked', pushFor: null });
      expect(fake.shown).toBe(0);
    });

    it('are for the guest who chose them, and for no other one', async () => {
      on(`guest:${GUEST.tag}`);
      me = GUEST;
      fake.has();
      fake.shown = 1;
      expect(push.isOn(settings)).toBe(true);
      expect(await push.settle(await fake.config(null))).toBe(true);
      expect(fake.log).toEqual([put(1)]);
      expect(fake.shown).toBe(1);
      me = { ...GUEST, tag: 'tag-of-guest-two' };
      expect(push.isOn(settings)).toBe(false);
      expect(await push.settle(await fake.config(null))).toBe(true);
      expect(fake.log.slice(1)).toEqual(['unsubscribe']);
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

  it('sends nothing twice when the switch is used while the first round is under way', async () => {
    const app = await start();
    await settled();
    const { before } = world;
    // The page starts again, and its first answer is from before the tap but comes after it.
    await world.stop(app);
    let go = (): void => undefined;
    const held = new Promise<void>((done) => (go = done));
    let isAnswered = false;
    world.before = async (r) => {
      if (r.path !== '/api/sync' || isAnswered) return before(r);
      isAnswered = true;
      const reply = world.server.handle(world.session, r, world.timers.clock.now());
      await held;
      return reply;
    };
    const next = world.tab({ push: fake.browser });
    await next.start();
    await until(() => isAnswered);
    fake.log.length = 0;
    expect(await next.turnOnNotices()).toBe('on');
    go();
    await world.quiet();
    await navigator.locks.request('pitchkin-push', () => undefined);
    expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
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

  it.each([
    ['cleared nothing itself', false],
    ['cleared everything with the answer', true],
  ])(
    'empties the phone when this is how it hears of a sign-out from elsewhere, and the browser %s',
    async (_, isCleared) => {
      const app = await withNotices();
      await world.network(false);
      await app.create(addBill(1));
      const { before } = world;
      world.before = async (r) => {
        // The answer takes the cookie along, so nothing after it would say why.
        if (r.path !== PATH) return problem(401, 'signed_out');
        if (isCleared) await deleteDatabase(world.name);
        return problem(401, 'device_revoked');
      };
      await app.turnOffNotices().catch(() => undefined);
      await until(() => app.phase === 'ended' && app.reason === 'revoked');
      expect(app.lost).toBe(1);
      expect(await leftovers(world.name)).toEqual([]);
      world.before = before;
    },
  );

  it('lets another tab take no bill while it empties the phone, and that tab says why too', async () => {
    const app = await withNotices();
    const other = await start();
    await settled();
    world.before = ({ path }) => problem(401, path === PATH ? 'device_revoked' : 'signed_out');
    // The first steps of the wipe hang, before any tab is told of it.
    const hangs = vi
      .spyOn(navigator.serviceWorker, 'getRegistrations')
      .mockReturnValue(new Promise(() => undefined));
    world.takes = (ms) => (ms === 3_000 ? 1_500 : ms);
    void app.turnOffNotices().catch(() => undefined);
    await until(() => app.phase === 'ending');
    await expect(other.create(addBill(1))).rejects.toThrow('signing_out');
    await world.pass(31_000);
    // It waits half a second before it believes a sign-out that it only heard of.
    await until(() => other.phase === 'ended');
    hangs.mockRestore();
    await until(() => app.phase === 'ended' && other.reason === 'revoked', 10_000);
    expect([app.reason, app.lost, other.lost]).toEqual(['revoked', 0, 0]);
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('does nothing before the server has said what it knows of this session', async () => {
    await world.stop(await withNotices());
    const { before } = world;
    const closed = problem(503, 'maintenance', { retryAfter: 60 });
    world.before = (r) => (r.path === PATH ? before(r) : closed);
    await start();
    await settled();
    expect(fake.log).toEqual([]);
    world.before = before;
    await world.pass(121_000);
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
    expect(await app.settings.all()).toMatchObject({
      notices: 'on',
      pushFor: `guest:${GUEST.tag}`,
    });
    expect(fake.log).toEqual(['ask', 'subscribe key', put(1)]);
    answer = OK;
    await app.enter(asks(world, GUEST, joined(GUEST)));
    await settled();
    expect(fake.log.slice(3)).toEqual([put(1)]);
  });

  /** Has the server answer no sync, and gives what ends that. */
  const silence = (): (() => void) => {
    const { before } = world;
    world.before = (r) => (r.path === PATH ? before(r) : { kind: 'offline' });
    return () => (world.before = before);
  };

  it('never hands an address on to somebody who turns them on before the first answer', async () => {
    const app = await withNotices();
    world.session = null;
    await world.pass(31_000);
    const goOn = silence();
    await app.enter(asks(world, MOM));
    await world.quiet();
    expect(app.config).toBe(null);
    expect(await app.turnOnNotices()).toBe('offline');
    goOn();
    await world.pass(65_000);
    await settled();
    expect(fake.log).toEqual(['ask', 'unsubscribe', 'subscribe key', put(2)]);
    expect(await app.settings.all()).toMatchObject({ notices: 'on', pushFor: MOM.account });
  });

  it('takes the address away in another tab when the one with the sign-in is closed', async () => {
    const one = await withNotices();
    const two = await start();
    await settled();
    world.session = null;
    await world.pass(31_000);
    expect(two.phase).toBe('signed_out');
    fake.log.length = 0;
    const goOn = silence();
    await one.enter(asks(world, MOM));
    goOn();
    await world.stop(one);
    // Nobody touches the tab: it asks by itself, because it was told.
    await settled();
    expect(two.identity?.account).toBe(MOM.account);
    expect(fake.log).toEqual(['unsubscribe']);
  });

  it('asks by itself in a tab that never heard who is here, when somebody comes in another one', async () => {
    world.session = null;
    const one = await start();
    let asked = 0;
    const send = (): Promise<Reply> => {
      asked += 1;
      return Promise.resolve({ kind: 'offline' });
    };
    const two = await world.started({ push: fake.browser, transport: { send } });
    expect(two.reason).toBe('offline');
    asked = 0;
    await one.enter(asks(world, MOM));
    // As soon as the wait after the lost requests is over.
    await world.pass(60_000);
    expect(asked).toBeGreaterThan(0);
  });

  it('takes the address away when only a round finds that somebody else is here', async () => {
    const app = await withNotices();
    // As when somebody signs in in Safari, whose session the installed app shares.
    world.session = MOM;
    await world.pass(31_000);
    await settled();
    expect(app.identity?.account).toBe(MOM.account);
    expect(fake.log).toEqual(['unsubscribe']);
  });

  it('tries at each round to end the address of the last person', async () => {
    const app = await withNotices();
    world.session = null;
    await world.pass(31_000);
    fake.stuck = new DOMException('', 'AbortError');
    await app.enter(asks(world, MOM));
    await settled();
    expect(await app.settings.all()).toMatchObject({ pushFor: ME });
    fake.stuck = null;
    await world.pass(31_000);
    await settled();
    expect(fake.log).toEqual(['unsubscribe']);
    expect(await app.settings.all()).toMatchObject({ pushFor: null });
  });

  it('asks a server that was down once at each round, until it has answered', async () => {
    const app = await start();
    await settled();
    answer = { kind: 'blocked', status: 500 };
    expect(await app.turnOnNotices()).toBe('on');
    fake.log.length = 0;
    const { length } = world.syncs;
    await world.pass(95_000);
    await settled();
    expect(fake.log.length).toBeGreaterThan(0);
    expect(fake.log.length).toBeLessThanOrEqual(world.syncs.length - length);
    fake.log.length = 0;
    answer = OK;
    await world.pass(95_000);
    await settled();
    expect(fake.log).toEqual([put(1)]);
  });

  it('chooses nothing while somebody may be coming in', async () => {
    const app = await withNotices();
    let come: (() => void) | undefined;
    const coming = app.enter(async () => {
      await new Promise<void>((done) => (come = done));
      return asks(world, MOM)();
    });
    await until(() => come !== undefined);
    expect(app.asking).toBe(true);
    await expect(app.turnOnNotices()).rejects.toThrow('not_ready');
    await expect(app.turnOffNotices()).rejects.toThrow('not_ready');
    expect(fake.log).toEqual([]);
    come?.();
    await coming;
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

it.each([
  [
    'Safari on an iPhone',
    'iPhone; CPU iPhone OS 18_0',
    'Version/18.0 Mobile/15E148 Safari/604.1',
    true,
  ],
  ['the app on the Home Screen', 'iPhone; CPU iPhone OS 18_0', 'Mobile/15E148', true],
  [
    'Chrome on an iPhone',
    'iPhone; CPU iPhone OS 18_0',
    'CriOS/140.0 Mobile/15E148 Safari/604.1',
    false,
  ],
  ['Firefox on an iPhone', 'iPhone; CPU iPhone OS 18_0', 'FxiOS/140.0 Mobile/15E148', false],
  [
    'Edge on an iPhone',
    'iPhone; CPU iPhone OS 18_0',
    'Version/18.0 EdgiOS/140.0 Mobile/15E148',
    false,
  ],
  [
    'Chrome on an Android phone',
    'Linux; Android 16; Pixel 9',
    'Chrome/140.0 Mobile Safari/537.36',
    false,
  ],
])('knows whether %s is signed in together with another copy', (_what, system, rest, expected) => {
  const userAgent = `Mozilla/5.0 (${system}) AppleWebKit/605.1.15 (KHTML, like Gecko) ${rest}`;
  expect(sharesSignIn({ userAgent, maxTouchPoints: 5 })).toBe(expected);
});
