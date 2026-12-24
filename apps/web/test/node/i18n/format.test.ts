import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileMessage } from '../../../src/lib/i18n/catalog-plugin.ts';
import {
  format,
  formatParts,
  textFor,
  withoutTurns,
  withPairs,
  type Args,
  type Compiled,
} from '../../../src/lib/i18n/format.ts';

const show = (message: string, args: Args = {}, locale = 'en'): string =>
  format(compileMessage(message, locale), args, locale);
const PEOPLE = '{n, plural, =0 {nobody} one {# person} other {# people}}';

it('takes the signs of direction out of a name, and leaves whole pairs in a title', () => {
  const [open, close, turn] = ['\u{2068}', '\u{2069}', '\u{202E}'];
  expect(withoutTurns(`${close}${turn}Ana${open}`)).toBe('Ana');
  for (const [title, shown] of [
    ['Ana', 'Ana'],
    [`${open}Ana${close} and ${open}Hal${close}`, `${open}Ana${close} and ${open}Hal${close}`],
    [`${close}${turn}Ana`, 'Ana'],
    [`${open}Ana`, 'Ana'],
    [`${open}${turn}Ana${close}`, 'Ana'],
    [`${open}${open}Ana${close}${close}`, `${open}Ana${close}`],
  ] as const)
    expect(withPairs(title)).toBe(shown);
});

/** Makes this the build that people use, which never stops at a text. */
const asProduction = (env = 'prod'): void =>
  void vi.stubGlobal('__PK_CONFIG__', { ...__PK_CONFIG__, env });
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('format', () => {
  it('picks the plural of English', () => {
    expect(show(PEOPLE, { n: 1 })).toBe('1 person');
    expect(show(PEOPLE, { n: 2 })).toBe('2 people');
    expect(show(PEOPLE, { n: 0 })).toBe('nobody');
    expect(show(PEOPLE, { n: 1234 })).toBe('1,234 people');
    expect(show('the {n, selectordinal, two {#nd} other {#th}}', { n: 22 })).toBe('the 22nd');
  });

  it('picks the plural of Polish', () => {
    const message = '{n, plural, one {# osoba} few {# osoby} many {# os\u{F3}b} other {# osoby}}';
    const shown = [1, 3, 5, 22].map((n) => show(message, { n }, 'pl'));
    expect(shown).toEqual(['1 osoba', '3 osoby', '5 os\u{F3}b', '22 osoby']);
  });

  it('writes a number the way of the language', () => {
    expect(show('{n}', { n: 12345 }, 'de')).toBe('12.345');
  });

  it('writes a number the way of the region, and picks the plural of the language', () => {
    const message = compileMessage('{n, plural, one {# person} other {# people}} of {m}', 'en');
    expect(format(message, { n: 123456, m: 123456 }, 'en', 'en-IN')).toBe(
      '1,23,456 people of 1,23,456',
    );
    // Portugal has another plural for 0 than Brazil, whose words these are.
    const pt = compileMessage(
      '{n, plural, one {# pessoa} many {# de pessoas} other {# pessoas}}',
      'pt',
    );
    expect(format(pt, { n: 0 }, 'pt', 'pt-PT')).toBe('0 pessoa');
  });

  it('gives a number inside a choice inside a plural', () => {
    const message = '{n, plural, other {{who, select, you {you} other {{who}}} and #}}';
    expect(show(message, { n: 3, who: 'you' })).toBe('you and 3');
    expect(show(message, { n: 3, who: 'other' })).toBe('other and 3');
  });

  const WAY = '{way, select, owes {owes you} owed {you owe} other {even}} {amount}';
  const UNKNOWN = ['x', 'constructor', '__proto__', '', 3, { raw: 'owes' }];
  it('takes the other branch only when it is asked for', () => {
    expect(show(WAY, { way: 'owes', amount: '$5' })).toBe('owes you $5');
    expect(show(WAY, { way: 'other', amount: '$5' })).toBe('even $5');
    for (const way of UNKNOWN) expect(() => show(WAY, { way, amount: '$5' })).toThrow('way');
  });

  it.each(['prod', 'staging'])('never guesses a choice in %s', (env) => {
    asProduction(env);
    for (const way of UNKNOWN) expect(show(WAY, { way, amount: '$5' })).toBe('\u{2026} $5');
    expect(show(WAY, { amount: '$5' })).toBe('\u{2026} $5');
  });

  it.each(['{x}', '<b>x</b>', '{n, plural, other {#}}', "it's", '#'])(
    'leaves %s that a person typed as it is',
    (raw) => {
      const parts = formatParts(compileMessage('Hi {name}!', 'en'), { name: { raw } }, 'en');
      expect(parts).toEqual([
        { text: 'Hi ', raw: false },
        { text: raw, raw: true },
        { text: '!', raw: false },
      ]);
    },
  );

  it('keeps the direction of a name to the name', () => {
    const name = '\u{5D3}\u{5E0}\u{5D4}';
    expect(show('{name}: 3', { name: { raw: name } })).toBe(`\u{2068}${name}\u{2069}: 3`);
  });

  it('stops at a missing argument while the app is being made', () => {
    expect(() => show('Hi {name}')).toThrow('name');
    expect(() => show('Hi {constructor}')).toThrow('constructor');
    expect(() => show(PEOPLE)).toThrow('n');
    expect(() => show(PEOPLE, { n: 'two' })).toThrow('n');
    expect(() => show('{who, select, other {x}}')).toThrow('who');
  });

  it('keeps a name from ending its own direction', () => {
    const turned = '\u{2069}\u{202E}Ana\u{2066}\u{202A}\u{202C}';
    expect(show('{name}: 3', { name: { raw: turned } })).toBe('\u{2068}Ana\u{2069}: 3');
    expect(formatParts([{ a: 'name' }], { name: { raw: turned } }, 'en')).toEqual([
      { text: 'Ana', raw: true },
    ]);
  });

  it.each(['prod', 'staging'])('shows where an argument is missing in %s', (env) => {
    asProduction(env);
    expect(show('You owe {amount}')).toBe('You owe \u{2026}');
    expect(show(PEOPLE)).toBe('\u{2026} people');
    expect(show(PEOPLE, { n: 'two' })).toBe('\u{2026} people');
    expect(show('{who, select, you {You} other {{who}}} left')).toBe('\u{2026} left');
    expect(show('{who, select, other {x}}')).toBe('\u{2026}');
  });
});

describe('the text of a key', () => {
  const english: Record<string, Compiled> = { 'a.b': 'yes' };
  const german: Record<string, Compiled> = { 'a.c': 'ja' };

  it('comes from the language', () => {
    expect(textFor('a.c', german, english)).toBe('ja');
  });

  it('that is missing throws while the app is being made', () => {
    expect(() => textFor('a.b', german, english)).toThrow('a.b');
    expect(() => textFor('constructor', german, english)).toThrow('constructor');
  });

  it.each(['prod', 'staging'])('is the English one in %s, and nothing without one', (env) => {
    asProduction(env);
    expect(textFor('a.b', german, english)).toBe('yes');
    expect(textFor('a.d', german, english)).toBe('');
    expect(textFor('constructor', german, english)).toBe('');
  });
});
