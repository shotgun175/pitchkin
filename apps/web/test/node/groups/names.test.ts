import { HOSTILE_TEXT, NAMES } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import {
  groupNameProblem,
  nameWarning,
  personNameProblem,
  sameName,
  skeleton,
} from '../../../src/lib/groups/names';

describe('the skeleton of a name', () => {
  it.each([
    ['another case', 'sam', 'Sam'],
    ['spaces', 'S a m', 'Sam'],
    ['Cyrillic letters', '\u{405}\u{430}m', 'Sam'],
    ['a mark', 'S\u{E1}m', 'Sam'],
    ['wide letters', '\u{FF33}\u{FF41}\u{FF4D}', 'Sam'],
    ['a joiner that nobody sees', 'S\u{200D}am', 'Sam'],
    ['a selector that nobody sees', 'Sam\u{FE0F}', 'Sam'],
    ['a control sign, which is not kept', 'Sa\0m', 'Sam'],
    ['large Cyrillic letters', '\u{412}\u{410}\u{420}\u{422}', 'BAPT'],
    ['the Cyrillic letter that looks like a c', '\u{421}leo', 'Cleo'],
    ['large Greek letters', '\u{39D}\u{399}\u{39A}\u{39F}', 'Niko'],
    ['an i without a dot', 'Al\u{131}', 'Ali'],
    ['a large i with a dot', '\u{130}pek', 'ipek'],
    ['a sharp s', 'Wei\u{DF}', 'WEISS'],
    ['a letter with a stroke', '\u{141}ukasz', 'Lukasz'],
    [
      'the two small sigmas',
      '\u{39D}\u{3AF}\u{3BA}\u{3BF}\u{3C2}',
      '\u{39D}\u{399}\u{39A}\u{39F}\u{3A3}',
    ],
    [
      'the short vowels of Arabic',
      '\u{643}\u{64E}\u{631}\u{64A}\u{645}',
      '\u{643}\u{631}\u{64A}\u{645}',
    ],
  ])('is the same with %s', (_, one, other) => {
    expect(skeleton(one)).toBe(skeleton(other));
    expect(nameWarning(one, [other])).toBe('same');
  });

  it('tells honest names apart', () => {
    const all = new Map(NAMES.map((name) => [skeleton(name), name]));
    expect(all.size).toBe(new Set(NAMES.map((name) => name.toLowerCase())).size);
    expect(nameWarning('Sam', ['Sam B'])).toBeNull();
    // In these a mark is a vowel, so two people would become one: Rama and Rami.
    expect(
      nameWarning('\u{930}\u{93E}\u{92E}\u{93E}', ['\u{930}\u{93E}\u{92E}\u{940}']),
    ).toBeNull();
  });

  it('takes any text', () => {
    for (const { text } of HOSTILE_TEXT.filter((each) => each.text.length < 5_000))
      expect(() => nameWarning(text, [text])).not.toThrow();
    expect(sameName('__proto__', ['constructor'])).toBeUndefined();
    // Nothing is left of either, which makes no two people one.
    expect(sameName('\u{200D}', ['\u{200C}'])).toBeUndefined();
  });
});

describe('the warning of a name', () => {
  it('is for a word of two alphabets that share letters', () => {
    expect(nameWarning('\u{405}\u{430}m', [])).toBe('mixed');
    expect(nameWarning('Ann \u{421}am', [])).toBe('mixed');
    // The control sign goes before the name is kept, and then it is one word.
    expect(nameWarning('Nor\0\u{430}', [])).toBe('mixed');
    expect(nameWarning('N\u{3BF}ra', [])).toBe('mixed');
  });

  it.each([
    ['Cyrillic', '\u{41C}\u{438}\u{440}\u{43E}\u{43D}'],
    ['Greek', '\u{39D}\u{3AF}\u{3BA}\u{3BF}\u{3C2}'],
    ['two words of two alphabets', 'Olesya \u{41E}\u{43B}\u{435}\u{441}\u{44F}'],
    ['two halves with a hyphen', 'Olesya-\u{41E}\u{43B}\u{435}\u{441}\u{44F}'],
    ['Chinese beside Latin', '\u{5C0F}\u{96E8}Amy'],
  ])('is not for %s', (_, name) => {
    expect(nameWarning(name, ['Sam'])).toBeNull();
  });

  it('names the one that is there', () => {
    expect(sameName('s a m', ['Ana', 'S\u{E1}m', 'Sam'])).toBe('S\u{E1}m');
  });
});

describe('the rule for a typed name', () => {
  it('counts what a person sees', () => {
    expect(personNameProblem('a'.repeat(40))).toBeNull();
    expect(personNameProblem('a'.repeat(41))).toBe('long');
    expect(groupNameProblem('a'.repeat(60))).toBeNull();
    expect(groupNameProblem('a'.repeat(61))).toBe('long');
    expect(personNameProblem(`  ${'a'.repeat(40)}  `)).toBeNull();
    expect(personNameProblem('\u{1F1E9}\u{1F1EA}'.repeat(40))).toBeNull();
  });

  it('refuses what shows nothing', () => {
    for (const nothing of ['', '  ', '\u{200B}', '\u{3164}'])
      expect(personNameProblem(nothing)).toBe('empty');
  });
});
