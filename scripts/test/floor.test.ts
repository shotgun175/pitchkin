import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { parse } from 'acorn';
import { describe, expect, it } from 'vitest';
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
