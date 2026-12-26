import { describe, expect, it } from 'vitest';
import english from 'virtual:catalog/en';
import pseudoLanguage from 'virtual:catalog/en-XA';
import push from 'virtual:catalog/push';
import time from 'virtual:catalog/time';
import {
  buildCatalogs,
  catalogPlugin,
  compileMessage,
  floorTextsOf,
  readMessages,
} from '../../../src/lib/i18n/catalog-plugin.ts';
import { format, type Compiled } from '../../../src/lib/i18n/format.ts';
import { LANGUAGES } from './languages.ts';

const MESSAGES = 'apps/web/src/lib/i18n/messages';
const NOTE = 'A note for a translator.';
/** Makes the file of a language from its messages. */
const file = (messages: Record<string, string>): string =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(messages).map(([key, message]) => [key, { message, note: NOTE }]),
    ),
  );
const PEOPLE = '{n, plural, one {# person} other {# people}}';

describe('a message', () => {
  it.each<[string, Compiled]>([
    ['Square up', 'Square up'],
    ["Don't use it", "Don't use it"],
    ['Hi {name}!', ['Hi ', { a: 'name' }, '!']],
    [
      PEOPLE,
      [{ k: 'cardinal', a: 'n', o: { one: [{ n: 1 }, ' person'], other: [{ n: 1 }, ' people'] } }],
    ],
    [
      '{n, plural, =0 {nobody} other {some}}',
      [{ k: 'cardinal', a: 'n', o: { '=0': ['nobody'], other: ['some'] } }],
    ],
    [
      'the {n, selectordinal, two {#nd} other {#th}}',
      ['the ', { k: 'ordinal', a: 'n', o: { two: [{ n: 1 }, 'nd'], other: [{ n: 1 }, 'th'] } }],
    ],
    [
      '{who, select, you {You} other {{who}}}',
      [{ k: 'select', a: 'who', o: { you: ['You'], other: [{ a: 'who' }] } }],
    ],
  ])('%s becomes parts', (message, parts) => {
    expect(compileMessage(message, 'en')).toEqual(parts);
  });

  it.each<[string, string, string]>([
    ['a syntax error', 'Hi {name', 'cannot be read'],
    ['a tag', 'Hi <b>you</b>', 'tag'],
    ['a tag inside a branch', '{n, plural, other {<b>#</b>}}', 'tag'],
    ['a number', 'You owe {n, number}', 'number'],
    ['a number with a style', 'You owe {n, number, ::currency/USD}', 'number'],
    ['a date', 'On {d, date, short}', 'date'],
    ['a time', 'At {d, time}', 'time'],
    ['an exact case without other', '{n, plural, =0 {none}}', 'cannot be read'],
    ['a category that English has not', '{n, plural, few {#} other {#}}', 'few'],
    ['an ordinal category that English has not', '{n, selectordinal, many {#} other {#}}', 'many'],
    ['an argument behind an apostrophe', "Delete '{name}'?", 'brace'],
    ['one of two arguments behind an apostrophe', "{name}: l'{name}", 'brace'],
    ['an empty branch', '{n, plural, one {# person} other {}}', 'other is empty'],
    ['a branch of one space', '{n, plural, one { } other {#}}', 'one is empty'],
    ['an offset', '{n, plural, offset:1 one {#} other {#}}', 'offset'],
  ])('is refused with %s', (_, message, why) => {
    expect(() => compileMessage(message, 'en')).toThrow(why);
  });

  it('takes the plural categories of its own language', () => {
    expect(() => compileMessage('{n, plural, one {#} few {#} other {#}}', 'pl')).not.toThrow();
  });
});

describe('the catalogs', () => {
  it('stop the build at a message that is refused, and name its key', () => {
    const { problems } = buildCatalogs({ en: file({ 'a.b': 'Hi <b>you</b>' }) }, false);
    expect(problems).toEqual([expect.stringMatching(/^en\.json: a\.b: .*tag/)]);
  });

  it.each<[string, Record<string, string>, string]>([
    ['another argument', { 'a.b': 'Hallo {wer}' }, 'a.b'],
    ['no argument', { 'a.b': 'Hallo' }, 'a.b'],
    ['one argument more', { 'a.b': 'Hallo {name} {n, plural, other {{more}}}' }, 'a.b'],
    ['no text for a key', {}, 'a.b'],
    ['a key that English has not', { 'a.b': 'Hallo {name}', 'a.c': 'x' }, 'a.c'],
  ])('refuse a translation with %s', (_, messages, key) => {
    const { problems } = buildCatalogs(
      { en: file({ 'a.b': 'Hi {name}' }), de: file(messages) },
      false,
    );
    expect(problems).toEqual([expect.stringContaining(`de.json: ${key}`)]);
  });

  it('take a translation that uses the same arguments in another way', () => {
    const { catalogs, problems } = buildCatalogs(
      { en: file({ 'a.b': `${PEOPLE} in {group}` }), ja: file({ 'a.b': '{group}: {n}' }) },
      false,
    );
    expect(problems).toEqual([]);
    expect(catalogs['ja']).toEqual({ 'a.b': [{ a: 'group' }, ': ', { a: 'n' }] });
  });

  it.each<[string, string, string]>([
    ['no JSON', '{', 'cannot be read'],
    ['a list', '[]', 'object'],
    ['a key without a dot', file({ hello: 'a' }), 'hello'],
    ['a key with a capital first', file({ 'Hello.you': 'a' }), 'Hello.you'],
    ['keys out of order', file({ 'b.a': 'a', 'a.a': 'a' }), 'a.a'],
    ['an entry without a message', '{"a.b": {"note": "A note for a translator."}}', 'message'],
    ['an empty message', file({ 'a.b': '' }), 'message'],
    ['no note', '{"a.b": {"message": "a"}}', 'note'],
    ['a short note', '{"a.b": {"message": "a", "note": "    short    "}}', 'note'],
    ['a dash', file({ 'a.b': 'one \u{2014} two' }), 'dash'],
    ...[0x2012, 0x2013, 0x2015].map((code): [string, string, string] => [
      `the dash ${code.toString(16)}`,
      file({ 'a.b': `1${String.fromCodePoint(code)}2` }),
      'dash',
    ]),
    ['a message of one space', file({ 'a.b': ' ' }), 'message'],
    ['a message that nobody sees', file({ 'a.b': '\u{2060}\u{3000}' }), 'message'],
    ['a space at the end', file({ 'a.b': 'Hi ' }), 'space'],
    ['a space at the start', file({ 'a.b': ' Hi' }), 'space'],
    ...[0xad, 0x200b, 0x200e, 0x202e, 0x2066, 0x2069, 0xfeff].map(
      (code): [string, string, string] => [
        `the sign ${code.toString(16)}, which nobody sees`,
        file({ 'a.b': `Hi${String.fromCodePoint(code)} you` }),
        'nobody sees',
      ],
    ),
    ['an entity', file({ 'a.b': 'You &amp; me' }), 'entity'],
    ['an entity by its number', file({ 'a.b': 'You &#x26; me' }), 'entity'],
    [
      'a key twice',
      `{"a.b": {"message": "a", "note": "${NOTE}"}, "a.b": {"message": "b", "note": "${NOTE}"}}`,
      'a.b: stands there twice',
    ],
    [
      'a message twice',
      `{"a.b": {"message": "a", "note": "${NOTE}", "message": "b"}}`,
      'message: stands there twice',
    ],
  ])('refuse %s', (_, text, why) => {
    expect(buildCatalogs({ en: text }, false).problems).toEqual([expect.stringContaining(why)]);
  });

  it('take the signs that a language needs inside its words', () => {
    // A joiner of an emoji, and the one between the halves of a Persian word.
    const text = file({ 'a.b': 'Hi \u{1F468}\u{200D}\u{1F373}', 'a.c': 'می\u{200C}روم, "a": {x}' });
    expect(buildCatalogs({ en: text }, false).problems).toEqual([]);
  });

  it('take a soft hyphen inside a word, but not in English', () => {
    const german = (message: string): string[] =>
      buildCatalogs({ en: file({ 'a.b': 'Sharing costs' }), de: file({ 'a.b': message }) }, false)
        .problems;
    expect(german('Kosten\u{AD}teilung in Euro')).toEqual([]);
    for (const wrong of [
      '\u{AD}Kosten',
      'Kosten\u{AD}',
      'Kosten \u{AD}teilung',
      'Kosten\u{AD}\u{AD}teilung',
    ])
      expect(german(wrong)).toEqual([expect.stringContaining('nobody sees')]);
    expect(buildCatalogs({ en: file({ 'a.b': 'Cost\u{AD}sharing' }) }, false).problems).toEqual([
      expect.stringContaining('nobody sees'),
    ]);
  });

  it('take keys with an underscore, sorted by code unit', () => {
    const text = file({ 'push.security.devices.signout_all': 'a', 'push.securityB.a1': 'b' });
    expect(buildCatalogs({ en: text }, false).problems).toEqual([]);
  });

  it('have the made-up language in a build that asks for it', () => {
    const files = { en: file({ 'a.b': 'Hi' }) };
    expect(Object.keys(buildCatalogs(files, false).catalogs)).toEqual(['en']);
    expect(Object.keys(buildCatalogs(files, true).catalogs)).toEqual(['en', 'en-XA']);
    expect(buildCatalogs(files, true).languages).toBe(1);
  });

  it('of the app have every key of English', () => {
    const { catalogs, problems } = buildCatalogs(readMessages(MESSAGES), true);
    expect(problems).toEqual([]);
    const keys = Object.keys(catalogs['en'] ?? {});
    expect(keys.length).toBeGreaterThan(0);
    for (const [language, catalog] of Object.entries(catalogs))
      expect(Object.keys(catalog), language).toEqual(keys);
  });

  it('come as modules: one for each language, and a small one for a service worker', () => {
    const { catalogs } = buildCatalogs(readMessages(MESSAGES), true);
    expect(english).toEqual(catalogs['en']);
    expect(pseudoLanguage).toEqual(catalogs['en-XA']);
    expect(time['en']).toEqual({ 'time.now': 'just now' });
    expect(Object.keys(push)).toEqual(Object.keys(catalogs));
    for (const texts of Object.values(push))
      expect(Object.keys(texts).filter((key) => !key.startsWith('push.'))).toEqual([]);
  });

  it('give the page for phones that cannot run the app its four texts in each language', () => {
    const { catalogs } = buildCatalogs(readMessages(MESSAGES), true);
    const texts = floorTextsOf(catalogs);
    expect(Object.keys(texts)).toEqual(LANGUAGES);
    const keys = ['floor.title', 'floor.body', 'floor.blocked.title', 'floor.blocked.body'];
    expect(texts['en']).toEqual(keys.map((key) => catalogs['en']?.[key]));
    expect(texts['en-XA']?.[0]).toMatch(/^\[.*\]$/);
    expect(() => floorTextsOf({ en: { 'floor.title': 'a' } })).toThrow('floor.body');
  });
});

describe('the made-up language', () => {
  /** Shows a message in English and in the made-up language. */
  const both = (message: string, args = {}): [string, string] => {
    const { catalogs, problems } = buildCatalogs({ en: file({ 'a.b': message }) }, true);
    expect(problems).toEqual([]);
    return [
      format(catalogs['en']?.['a.b'] ?? '', args, 'en'),
      format(catalogs['en-XA']?.['a.b'] ?? '', args, 'en-XA'),
    ];
  };

  it.each([1, 5])('keeps the branch of a plural for %i, bracketed once', (n) => {
    const [plain, long] = both(PEOPLE, { n });
    expect(long).toMatch(new RegExp(`^\\[${n} [^\\[\\]a-z]+\\]$`));
    expect(long.length).toBeGreaterThanOrEqual(1.3 * plain.length);
  });

  it('keeps arguments, and brackets the whole and each branch', () => {
    expect(both('Hi {name}', { name: 'Ana' })[1]).toMatch(/^\[[^a-z]+ Ana~+\]$/);
    expect(both('{name}', { name: 'Ana' })[1]).toBe('[Ana]');
    expect(both(`{name} and ${PEOPLE}`, { name: 'Ana', n: 2 })[1]).toMatch(
      /^\[Ana [^a-z[\]]+ \[2 [^a-z[\]]+~\]~+\]$/,
    );
    const nested = `{a, select, b {${PEOPLE}} other {x}}`;
    expect(both(nested, { a: 'b', n: 2 })[1]).toMatch(/^\[2 [^[\]]+\]$/);
  });

  it('is at least 1.3 times longer and has no plain letter left', () => {
    const [plain, long] = both('The quick brown fox jumps over the lazy dog, THE QUICK BROWN FOX');
    expect(long.length).toBeGreaterThanOrEqual(1.3 * plain.length);
    expect(long).not.toMatch(/[A-Za-z]/);
  });
});

describe('the texts of the app itself', () => {
  /** Gives the texts of a module as the plugin writes them. */
  function load(name: string, isSplit: boolean): Record<string, Compiled> {
    const { load } = catalogPlugin({ pseudo: false, isSplit });
    if (typeof load !== 'function') throw new Error('the plugin loads nothing');
    const made = load.call({ addWatchFile: () => undefined } as never, `\0virtual:catalog/${name}`);
    if (typeof made !== 'string') throw new Error('it is no module');
    return JSON.parse(made.slice('export default '.length, -1)) as Record<string, Compiled>;
  }

  it('come in two parts, which have every text once', () => {
    const [first, rest] = [load('en', true), load('rest', true)];
    expect(Object.keys(first).filter((key) => key in rest)).toEqual([]);
    expect({ ...first, ...rest }).toEqual(english);
    // The list of the groups is the first page; what is about one group is not.
    expect(first).toHaveProperty(['groups.empty']);
    expect(first).toHaveProperty(['banner.offline']);
    expect(rest).toHaveProperty(['groups.name']);
    expect(rest).toHaveProperty(['privacy.title']);
  });

  it('come in one for a test, which mounts a part of a screen without its route', () => {
    expect(load('en', false)).toEqual(english);
  });
});
