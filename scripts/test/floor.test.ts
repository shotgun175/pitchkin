import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { parse } from 'acorn';
import { describe, expect, it, vi } from 'vitest';
import { floorTexts, withFloorTexts } from '../app-build.mjs';

const FLOOR = readFileSync('apps/web/static/floor.js', 'utf8');
const EN = [
  'Please update your phone',
  'Pitchkin needs iOS 16.4 or later, or Chrome 111 or later. Update your phone or your browser, then open Pitchkin again.',
  "Pitchkin can't store anything here",
  'This phone or browser blocks the storage Pitchkin needs. If Lockdown Mode is on, turn it off for this website, then open Pitchkin again.',
] as const;

/** A node of the stand-in for a document. */
type Item = { tag: string; className?: string; lang?: string; textContent?: string; items: Item[] };
const item = (tag: string): Item & { appendChild(child: Item): void } => {
  const items: Item[] = [];
  return { tag, items, appendChild: (child) => void items.push(child) };
};

/** What the phone has: everything the app needs, except what a test takes away. */
type Phone = {
  CSS?: unknown;
  CompressionStream?: unknown;
  indexedDB?: unknown;
  localStorage?: unknown;
  structuredClone?: unknown;
  Intl?: unknown;
  navigator: { locks?: unknown; languages?: unknown };
};
const phone = (): Phone => ({
  CSS: {
    supports: (name: string, value: string) =>
      `${name}: ${value}` === 'color: color-mix(in srgb, red, blue)',
  },
  CompressionStream: class {},
  indexedDB: {},
  localStorage: {},
  structuredClone: () => undefined,
  Intl: { Segmenter: class {} },
  navigator: { locks: {}, languages: ['en-US'] },
});

/** Runs the script on a phone, and gives what it left. */
function run(
  device: Phone,
  { source = FLOOR, hash = '#secret', path = '/i/a', readyState = 'complete' } = {},
) {
  const body = { ...item('body'), textContent: 'the app' };
  const replaced: unknown[][] = [];
  let ready: (() => void) | undefined;
  const page: Record<string, unknown> = {
    document: {
      body,
      readyState,
      createElement: item,
      addEventListener: (name: string, listener: () => void) => {
        if (name === 'DOMContentLoaded') ready = listener;
      },
    },
    location: {
      pathname: path,
      search: '?b=1',
      hash,
      href: `https://example.com${path}?b=1${hash}`,
    },
    history: {
      state: { kept: 1 },
      replaceState: (...args: unknown[]) => {
        // A browser reads the address as a link on the page, and refuses one that leads elsewhere.
        const to = new URL(String(args[2]), `https://example.com${path}`);
        if (to.origin !== 'https://example.com') throw new Error('SecurityError');
        replaced.push(args);
      },
    },
  };
  Object.defineProperties(page, Object.getOwnPropertyDescriptors(device));
  page['window'] = page;
  runInContext(source, createContext(page));
  return { page, body, replaced, ready };
}

describe('the scripts that run before the app', () => {
  it.each(['floor.js', 'tt.js'])('%s is written for the oldest browser', (name) => {
    const text = readFileSync(`apps/web/static/${name}`, 'utf8');
    expect(() => parse(text, { ecmaVersion: 5 })).not.toThrow();
    expect(() => parse(`${text}\nconst a = 1;`, { ecmaVersion: 5 })).toThrow();
  });
});

describe('floor.js', () => {
  it('leaves a phone alone that has all the app needs', () => {
    const { page, body, replaced, ready } = run(phone());
    expect(page).not.toHaveProperty('__pkFloor');
    expect(body).toMatchObject({ textContent: 'the app', items: [] });
    expect(replaced).toEqual([]);
    expect(ready).toBeUndefined();
  });

  it.each<[string, (device: Phone) => void]>([
    ['color-mix', (device) => (device.CSS = { supports: () => false })],
    ['CSS.supports', (device) => delete device.CSS],
    ['CompressionStream', (device) => delete device.CompressionStream],
    ['Intl.Segmenter', (device) => (device.Intl = {})],
    ['structuredClone', (device) => delete device.structuredClone],
    [
      'CompressionStream and indexedDB',
      (device) => {
        delete device.CompressionStream;
        delete device.indexedDB;
      },
    ],
  ])('shows the page without %s, and drops the secret of the address', (_, take) => {
    const device = phone();
    take(device);
    const { page, body, replaced } = run(device);
    expect(page['__pkFloor']).toBe(false);
    expect(replaced).toEqual([[{ kept: 1 }, '', 'https://example.com/i/a?b=1']]);
    expect(body.textContent).toBe('');
    expect(body.items).toMatchObject([
      {
        tag: 'main',
        className: 'pk-floor',
        lang: 'en',
        items: [
          { tag: 'h1', textContent: EN[0] },
          { tag: 'p', textContent: EN[1] },
        ],
      },
    ]);
  });

  it.each<[string, (device: Phone) => void]>([
    ['navigator.locks', (device) => delete device.navigator.locks],
    ['indexedDB', (device) => delete device.indexedDB],
    [
      'an indexedDB that may be looked at',
      (device) =>
        Object.defineProperty(device, 'indexedDB', {
          get: () => {
            throw new Error('not allowed');
          },
        }),
    ],
    ['localStorage', (device) => (device.localStorage = null)],
    [
      'a localStorage that may be looked at',
      (device) =>
        Object.defineProperty(device, 'localStorage', {
          get: () => {
            throw new Error('not allowed');
          },
        }),
    ],
  ])('says that storage is blocked on a new phone without %s', (_, take) => {
    const device = phone();
    take(device);
    const { page, body, replaced } = run(device);
    expect(page['__pkFloor']).toBe(false);
    expect(replaced).toHaveLength(1);
    expect(body.items).toMatchObject([
      { className: 'pk-floor', items: [{ textContent: EN[2] }, { textContent: EN[3] }] },
    ]);
  });

  it('drops the secret of an address whose path looks like another site', () => {
    const device = phone();
    delete device.CompressionStream;
    const { body, replaced } = run(device, { path: '//evil.example/x' });
    expect(replaced).toEqual([[{ kept: 1 }, '', 'https://example.com//evil.example/x?b=1']]);
    expect(body.items).toHaveLength(1);
  });

  it('shows the page also when the browser keeps the address', () => {
    const device = phone();
    delete device.CompressionStream;
    const refusing = FLOOR.replace('history.replaceState(', 'history.refuse(');
    expect(refusing).not.toBe(FLOOR);
    for (const readyState of ['complete', 'loading']) {
      const { body, ready } = run(device, { source: refusing, readyState });
      ready?.();
      expect(body.items, readyState).toHaveLength(1);
    }
  });

  it('leaves an address without a secret as it is', () => {
    const device = phone();
    delete device.CompressionStream;
    expect(run(device, { hash: '' }).replaced).toEqual([]);
  });

  it('waits for the document, but not with the secret', () => {
    const device = phone();
    delete device.CompressionStream;
    const { page, body, replaced, ready } = run(device, { readyState: 'loading' });
    expect(page['__pkFloor']).toBe(false);
    expect(replaced).toHaveLength(1);
    expect(body.items).toEqual([]);
    ready?.();
    expect(body.items).toHaveLength(1);
  });
});

describe('the texts of floor.js', () => {
  const all = {
    en: ['a', 'b', 'c', 'd'],
    de: ['</script> "c"', "d'\u2028", 'e', 'f'],
    'pt-BR': ['g', 'h', 'i', 'j'],
  } as const;
  const source = withFloorTexts(FLOOR, all);

  it('holds the English ones, between its marks', () => {
    expect(floorTexts(FLOOR)).toEqual({ en: EN });
  });

  it('are the English ones of the catalog', () => {
    const catalog = JSON.parse(
      readFileSync('apps/web/src/lib/i18n/messages/en.json', 'utf8'),
    ) as Record<string, { message: string }>;
    const keys = ['floor.title', 'floor.body', 'floor.blocked.title', 'floor.blocked.body'];
    expect(keys.map((key) => catalog[key]?.message)).toEqual(EN);
  });

  it('takes every language of a build', () => {
    expect(floorTexts(source)).toEqual(all);
    expect(() => parse(source, { ecmaVersion: 5 })).not.toThrow();
    expect(withFloorTexts(source, { en: EN })).toBe(withFloorTexts(FLOOR, { en: EN }));
  });

  it('stops when the marks are gone, or English is', () => {
    expect(() => withFloorTexts('var texts = {};', all)).toThrow('floor.js');
    expect(() => withFloorTexts(FLOOR, { de: ['a', 'b', 'c', 'd'] })).toThrow('English');
  });

  it('stops when a language has not all four texts', () => {
    const three = ['a', 'b', 'c'] as unknown as typeof EN;
    expect(() => withFloorTexts(FLOOR, { en: EN, de: three })).toThrow('de');
  });

  it.each<[unknown, string]>([
    [['de-AT', 'en'], 'de'],
    [['DE'], 'de'],
    [['fr', 'pt-br', 'de'], 'pt-BR'],
    [['pt'], 'en'],
    [['constructor', 'de'], 'de'],
    [['fr'], 'en'],
    [[], 'en'],
    [undefined, 'en'],
  ])('answers %j in %s', (languages, expected) => {
    const device = phone();
    delete device.CompressionStream;
    device.navigator.languages = languages;
    expect(run(device, { source }).body.items).toMatchObject([
      { lang: expected, items: [{ textContent: all[expected as keyof typeof all][0] }, {}] },
    ]);
  });
});

describe('floor.js on a phone whose version does not start', () => {
  /** A version that has its files and waits for the app to let it take over. */
  function newWorker() {
    const heard: unknown[] = [];
    let changed = (): void => undefined;
    const worker = {
      state: 'installed',
      addEventListener: (_: string, fn: () => void) => void (changed = fn),
      postMessage: (message: unknown) => void heard.push(message),
    };
    const become = (state: string): void => {
      worker.state = state;
      changed();
    };
    return { worker, heard, become };
  }

  /** Runs the script in a page with workers, a memory and a time that the test makes pass. */
  function open({
    waiting = null as object | null,
    memory = new Map<string, string>(),
    at = 0,
    change = null as ((device: Phone) => void) | null,
  }) {
    const device = phone();
    change?.(device);
    const registration = { waiting };
    const events = new Map<string, () => void>();
    const timers: { at: number; fn: () => void }[] = [];
    const seen = { now: at, loads: 0 };
    Object.assign(device.navigator, {
      serviceWorker: { getRegistration: () => Promise.resolve(registration) },
    });
    Object.assign(device, {
      sessionStorage: {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => void memory.set(key, value),
      },
      setTimeout: (fn: () => void, ms: number) => void timers.push({ at: seen.now + ms, fn }),
      addEventListener: (what: string, fn: () => void) => void events.set(what, fn),
      Date: class {
        getTime = (): number => seen.now;
      },
    });
    const { page, replaced } = run(device);
    Object.assign(page['location'] as object, { reload: () => void (seen.loads += 1) });
    const calm = (): Promise<void> => new Promise((done) => setImmediate(done));
    return {
      page,
      replaced,
      registration,
      seen,
      fail: async (what = 'error') => {
        events.get(what)?.();
        await calm();
      },
      pass: async (ms: number) => {
        const end = seen.now + ms;
        for (;;) {
          const next = timers.findIndex((timer) => timer.at <= end);
          const [timer] = next < 0 ? [] : timers.splice(next, 1);
          if (timer === undefined) break;
          seen.now = timer.at;
          timer.fn();
          await calm();
        }
        seen.now = end;
      },
    };
  }
  const SKIP = [{ t: 'skip' }];

  it('lets the one that waits take over, and loads once when it has', async () => {
    const { worker, heard, become } = newWorker();
    const { pass, seen } = open({ waiting: worker });
    await pass(4_999);
    expect(heard).toEqual([]);
    await pass(20_000);
    expect(heard).toEqual(SKIP);
    become('activating');
    expect(seen.loads).toBe(0);
    become('activated');
    expect(seen.loads).toBe(1);
  });

  // The verdict may be a mistake of this version, which the next one has mended.
  it('does so too where it stopped the page as too old, and gives the link back for it', async () => {
    const { worker, heard, become } = newWorker();
    const { pass, seen, page, replaced } = open({
      waiting: worker,
      change: (device) => delete device.CompressionStream,
    });
    expect(page['__pkFloor']).toBe(false);
    await pass(20_000);
    expect(heard).toEqual(SKIP);
    expect(replaced.map((args) => args[2])).toEqual(['https://example.com/i/a?b=1']);
    become('activated');
    expect(seen.loads).toBe(1);
    expect(replaced.at(-1)?.[2]).toBe('https://example.com/i/a?b=1#secret');
  });

  // The app has taken it out of the address before it failed, and is the only one that knows it.
  it('lets the app give a link back before it loads', async () => {
    const { worker, become } = newWorker();
    const { page, pass, seen } = open({ waiting: worker });
    const loads: number[] = [];
    page['__pkBack'] = () => void loads.push(seen.loads);
    await pass(5_000);
    expect(loads).toEqual([]);
    become('activated');
    expect([loads, seen.loads]).toEqual([[0], 1]);
  });

  it.each(['error', 'unhandledrejection'])('does so at once after an %s', async (what) => {
    const { worker, heard } = newWorker();
    const { fail } = open({ waiting: worker });
    await fail(what);
    await fail(what);
    expect(heard).toEqual(SKIP);
  });

  it('goes on looking while there is none, and asks each one once', async () => {
    const [one, two] = [newWorker(), newWorker()];
    const { pass, fail, registration } = open({});
    await fail();
    await pass(30_000);
    registration.waiting = one.worker;
    await pass(30_000);
    registration.waiting = two.worker;
    await pass(30_000);
    expect([one.heard, two.heard]).toEqual([SKIP, SKIP]);
  });

  it('leaves it to an app that lives, whenever that says so', async () => {
    const { worker, heard } = newWorker();
    const early = open({ waiting: worker });
    early.page['__pkAlive'] = true;
    await early.fail();
    await early.pass(60_000);
    expect(heard).toEqual([]);
    const asking = open({ waiting: worker });
    const failed = asking.fail();
    asking.page['__pkAlive'] = true;
    await failed;
    expect(heard).toEqual([]);
    const late = newWorker();
    const { page, fail, seen } = open({ waiting: late.worker });
    await fail();
    page['__pkAlive'] = true;
    late.become('activated');
    expect(late.heard).toEqual(SKIP);
    expect(seen.loads).toBe(0);
  });

  it('loads by itself once a minute at most', async () => {
    const memory = new Map<string, string>();
    const loads: number[] = [];
    for (const at of [1_000_000, 1_059_999, 1_060_000, 900_000]) {
      const { worker, become } = newWorker();
      const { fail, seen } = open({ waiting: worker, memory, at });
      await fail();
      become('activated');
      loads.push(seen.loads);
    }
    // The last clock was set back, which says nothing.
    expect(loads).toEqual([1, 0, 1, 1]);
  });

  it('leaves the load to the person where the tab cannot remember it', async () => {
    const { worker, heard, become } = newWorker();
    const memory = new Map<string, string>();
    memory.set = () => {
      throw new Error('QuotaExceededError');
    };
    const { fail, seen } = open({ waiting: worker, memory });
    await fail();
    become('activated');
    expect(heard).toEqual(SKIP);
    expect(seen.loads).toBe(0);
  });

  it('says nothing where the browser refuses to look', async () => {
    const device = phone();
    const getRegistration = vi.fn(() => Promise.reject(new Error('no')));
    Object.assign(device.navigator, { serviceWorker: { getRegistration } });
    const events: (() => void)[] = [];
    Object.assign(device, {
      setTimeout: () => undefined,
      addEventListener: (_: string, fn: () => void) => void events.push(fn),
    });
    run(device);
    events[0]?.();
    await new Promise((done) => setImmediate(done));
    expect(getRegistration).toHaveBeenCalledOnce();
  });
});
