import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { parse } from 'acorn';
import { describe, expect, it } from 'vitest';
import { floorTexts, withFloorTexts } from '../app-build.mjs';

const FLOOR = readFileSync('apps/web/static/floor.js', 'utf8');
const EN: readonly [string, string] = [
  'Please update your phone',
  'Pitchkin needs iOS 16.4 or later, or Chrome 111 or later. Update your phone or your browser, then open Pitchkin again.',
];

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
  structuredClone: () => undefined,
  Intl: { Segmenter: class {} },
  navigator: { locks: {}, languages: ['en-US'] },
});

/** Runs the script on a phone, and gives what it left. */
function run(device: Phone, { source = FLOOR, hash = '#secret', readyState = 'complete' } = {}) {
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
      pathname: '/i/a',
      search: '?b=1',
      hash,
      href: `https://example.com/i/a?b=1${hash}`,
    },
    history: { state: { kept: 1 }, replaceState: (...args: unknown[]) => replaced.push(args) },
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
    ['navigator.locks', (device) => delete device.navigator.locks],
    ['indexedDB', (device) => delete device.indexedDB],
    ['Intl.Segmenter', (device) => (device.Intl = {})],
    ['structuredClone', (device) => delete device.structuredClone],
    [
      'an indexedDB that may be looked at',
      (device) =>
        Object.defineProperty(device, 'indexedDB', {
          get: () => {
            throw new Error('not allowed');
          },
        }),
    ],
  ])('shows the page without %s, and drops the secret of the address', (_, take) => {
    const device = phone();
    take(device);
    const { page, body, replaced } = run(device);
    expect(page['__pkFloor']).toBe(false);
    expect(replaced).toEqual([[{ kept: 1 }, '', '/i/a?b=1']]);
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
    en: ['a', 'b'],
    de: ['</script> "c"', "d'\u2028"],
    'pt-BR': ['e', 'f'],
  } as const;
  const source = withFloorTexts(FLOOR, all);

  it('holds the English ones, between its marks', () => {
    expect(floorTexts(FLOOR)).toEqual({ en: EN });
  });

  it('are the English ones of the catalog', () => {
    const catalog = JSON.parse(
      readFileSync('apps/web/src/lib/i18n/messages/en.json', 'utf8'),
    ) as Record<string, { message: string }>;
    expect([catalog['floor.title']?.message, catalog['floor.body']?.message]).toEqual(EN);
  });

  it('takes every language of a build', () => {
    expect(floorTexts(source)).toEqual(all);
    expect(() => parse(source, { ecmaVersion: 5 })).not.toThrow();
    expect(withFloorTexts(source, { en: EN })).toBe(withFloorTexts(FLOOR, { en: EN }));
  });

  it('stops when the marks are gone, or English is', () => {
    expect(() => withFloorTexts('var texts = {};', all)).toThrow('floor.js');
    expect(() => withFloorTexts(FLOOR, { de: ['a', 'b'] })).toThrow('English');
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
