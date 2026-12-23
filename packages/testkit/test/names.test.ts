import { describe, expect, it } from 'vitest';
import { GROUP_NAMES, NAMES } from '../src/names';

const graphemes = (text: string): number =>
  Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)).length;

describe('invented names (spec 12.11)', () => {
  it('has about two dozen different names that stress the UI and Intl', () => {
    expect(NAMES.length).toBe(25);
    expect(new Set(NAMES).size).toBe(NAMES.length);
  });

  it('includes a 40-grapheme name, a single letter, an emoji and a zero-width joiner', () => {
    expect(NAMES.filter((name) => graphemes(name) === 40)).toHaveLength(1);
    expect(NAMES.some((name) => graphemes(name) === 1)).toBe(true);
    expect(NAMES.some((name) => /\p{Extended_Pictographic}/u.test(name))).toBe(true);
    expect(NAMES.some((name) => name.includes('\u{200D}'))).toBe(true);
  });

  it('includes Cyrillic, Arabic, Hebrew and Chinese script', () => {
    for (const script of [
      /\p{Script=Cyrillic}/u,
      /\p{Script=Arabic}/u,
      /\p{Script=Hebrew}/u,
      /\p{Script=Han}/u,
    ]) {
      expect(
        NAMES.some((name) => script.test(name)),
        String(script),
      ).toBe(true);
    }
  });

  it('keeps every name within the 40-grapheme seat limit', () => {
    for (const name of NAMES) expect(graphemes(name), name).toBeLessThanOrEqual(40);
  });

  it('has the five invented group names', () => {
    expect(GROUP_NAMES).toEqual([
      'Lakeside cabin weekend',
      'Maple Street flat',
      'Spring tea trip',
      'Book club',
      'Gulf conference',
    ]);
  });
});
