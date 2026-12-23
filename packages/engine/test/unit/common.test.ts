import * as v from 'valibot';
import { describe, expect, it, vi } from 'vitest';
import { isObject } from '../../src/json';
import {
  allDifferent,
  amount,
  cappedList,
  category,
  currency,
  currencyMap,
  day,
  decimalText,
  entityId,
  exponent,
  flag,
  isDay,
  jsonObject,
  lineId,
  positiveAmount,
  seatId,
  seatMap,
  signedAmount,
  text,
  timestamp,
} from '../../src/schemas/common';
import { parseWith } from '../../src/schemas/issues';
import { CURRENCY_EXPONENTS } from '../../src/money/currencies';
import { graphemeCount, LIMITS, MAX_GROUP_SEATS } from '../../src/text/normalize';
import { ENGINE_VERSION, ENGINE_VERSIONS, SCHEMA_VERSION } from '../../src/version';

/** The codes a schema answers for an input, or [] when it passes. */
const codes = (schema: v.GenericSchema, input: unknown): string[] => {
  const result = parseWith(schema, input);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
};

describe('isDay', () => {
  it('accepts real calendar days only', () => {
    expect(isDay('2026-10-15')).toBe(true);
    expect(isDay('2024-02-29')).toBe(true);
    expect(isDay('2000-02-29')).toBe(true);
    expect(isDay('1900-02-29')).toBe(false);
    expect(isDay('2026-02-29')).toBe(false);
    expect(isDay('2026-04-31')).toBe(false);
    expect(isDay('2026-13-01')).toBe(false);
    expect(isDay('2026-00-10')).toBe(false);
    expect(isDay('2026-10-00')).toBe(false);
    expect(isDay('0000-01-01')).toBe(false);
    expect(isDay('2026-1-5')).toBe(false);
    expect(isDay('15/10/2026')).toBe(false);
  });
});

describe('field schemas (spec 7.1, 7.7, 7.11)', () => {
  it('checks ids by shape', () => {
    expect(codes(entityId, '0199f2a0-0000-7000-8000-000000000001')).toEqual([]);
    expect(codes(entityId, '0199F2A0-0000-7000-8000-000000000001')).toEqual(['id']);
    expect(codes(entityId, 7)).toEqual(['type']);
    expect(codes(seatId, 's000000001')).toEqual([]);
    expect(codes(seatId, 's00000000l')).toEqual(['seat_id']);
    expect(codes(lineId, 'n000000001')).toEqual([]);
    expect(codes(lineId, 'n0000001')).toEqual(['line_id']);
  });

  it('holds amounts to whole minor units within the cap', () => {
    expect(codes(amount, 0)).toEqual([]);
    expect(codes(amount, 10_000_000_000_000)).toEqual([]);
    expect(codes(amount, 10_000_000_000_001)).toEqual(['amount']);
    expect(codes(amount, -1)).toEqual(['amount']);
    expect(codes(amount, 1.5)).toEqual(['amount']);
    expect(codes(amount, '10')).toEqual(['type']);
    expect(codes(positiveAmount, 0)).toEqual(['amount']);
    expect(codes(signedAmount, -10_000_000_000_000)).toEqual([]);
    expect(codes(timestamp, 1_792_022_400_000)).toEqual([]);
  });

  it('checks currencies, exponents, categories, flags, days and decimals', () => {
    expect(codes(currency, 'JPY')).toEqual([]);
    expect(codes(currency, 'XAU')).toEqual(['currency']);
    expect(codes(exponent, 4)).toEqual([]);
    expect(codes(exponent, 5)).toEqual(['exponent']);
    expect(codes(category, 'food.groceries')).toEqual([]);
    expect(codes(category, 'food')).toEqual(['category']);
    expect(codes(flag, 1)).toEqual([]);
    expect(codes(flag, 2)).toEqual(['flag']);
    expect(codes(day, '2026-10-15')).toEqual([]);
    expect(codes(day, '2026-10-32')).toEqual(['date']);
    expect(codes(decimalText, '1.0835')).toEqual([]);
    expect(codes(decimalText, '1e3')).toEqual(['decimal']);
  });

  it('refuses a decimal longer than 40 characters', () => {
    expect(codes(decimalText, `1.${'0'.repeat(38)}`)).toEqual([]);
    expect(codes(decimalText, `1.${'0'.repeat(39)}`)).toEqual(['decimal']);
    expect(codes(decimalText, '9'.repeat(50_000))).toEqual(['decimal']);
  });

  it('normalizes typed text, then refuses it empty or too long', () => {
    expect(parseWith(text('line', 5), '  Sam   Lee ')).toEqual({
      ok: false,
      issues: [{ path: '', code: 'too_long' }],
    });
    expect(parseWith(text('line', 7), '  Sam   Lee ')).toEqual({ ok: true, value: 'Sam Lee' });
    expect(codes(text('line', 40), ' \u{200B} ')).toEqual(['name_invalid']);
    expect(codes(text('multiline', 10), 3)).toEqual(['type']);
  });

  it('refuses text that shows nothing, and text whose size the grapheme count hides', () => {
    for (const blank of ['\u{200D}', '\u{3164}', '\u{AD}', '\u{2800}', '\u{FE0F}'])
      expect(codes(text('line', 40), blank)).toEqual(['name_invalid']);
    const family = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}';
    expect(codes(text('line', 40), family.repeat(40))).toEqual([]);
    const one = `\u{1F468}${'\u{200D}\u{1F468}'.repeat(213)}`;
    expect([one.length, codes(text('line', 40), one)]).toEqual([641, ['too_long']]);
    expect(codes(text('line', 40), `\u{1F468}${'\u{200D}\u{1F468}'.repeat(212)}`)).toEqual([]);
  });

  it('refuses one grapheme of any size, before it counts graphemes', () => {
    const huge = [
      `a${'\u{200D}'.repeat(100_000)}`,
      `\u{1F3F4}${'\u{E0067}'.repeat(50_000)}\u{E007F}`,
      `\u{1F468}${'\u{200D}\u{1F468}'.repeat(29_999)}`,
    ];
    const segment = vi.spyOn(Intl.Segmenter.prototype, 'segment');
    try {
      for (const name of huge) expect(codes(text('line', 40), name)).toEqual(['too_long']);
      expect(segment).not.toHaveBeenCalled();
      expect(codes(text('line', 40), 'Sam')).toEqual([]);
      expect(segment).toHaveBeenCalledTimes(1);
    } finally {
      segment.mockRestore();
    }
  });

  it('refuses a raw text over twice its cap before it is normalized', () => {
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      for (const [kind, limit] of [
        ['line', LIMITS.seatName],
        ['multiline', LIMITS.note],
      ] as const) {
        const most = limit * 32;
        const padded = `Sam${' '.repeat(most - 3)}`;
        expect(parseWith(text(kind, limit), padded)).toEqual({ ok: true, value: 'Sam' });
        expect(normalize).toHaveBeenCalledTimes(1);
        normalize.mockClear();
        expect(codes(text(kind, limit), `${padded} `)).toEqual(['too_long']);
        expect(normalize).not.toHaveBeenCalled();
      }
    } finally {
      normalize.mockRestore();
    }
  });

  it('keeps 40 of the longest standard emoji and refuses 40 families with skin tones', () => {
    // A kiss between two people with skin tones is 15 code units, the longest standard sequence.
    const kiss =
      '\u{1F469}\u{1F3FD}\u{200D}\u{2764}\u{FE0F}\u{200D}\u{1F48B}\u{200D}\u{1F468}\u{1F3FD}';
    expect([kiss.length, graphemeCount(kiss)]).toEqual([15, 1]);
    expect(codes(text('line', 40), kiss.repeat(40))).toEqual([]);
    // A family with a skin tone on all four people is one grapheme of 19 code units, but not a
    // standard emoji. 33 of them fit in the 640 code units of a 40 grapheme name; 40 do not.
    const family = ['\u{1F468}', '\u{1F469}', '\u{1F467}', '\u{1F466}']
      .map((person) => `${person}\u{1F3FD}`)
      .join('\u{200D}');
    expect([family.length, graphemeCount(family)]).toEqual([19, 1]);
    expect(codes(text('line', 40), family.repeat(33))).toEqual([]);
    expect(codes(text('line', 40), family.repeat(40))).toEqual(['too_long']);
  });

  it('refuses a map or a list past its cap before it reads one key or value', () => {
    const seat = (n: number): string => `s${String(n).padStart(9, '0')}`;
    let read = 0;
    const value = v.custom<number>(() => {
      read += 1;
      return true;
    });
    const mapOf = (keys: readonly string[]): unknown =>
      Object.fromEntries(keys.map((key) => [key, 1]));
    const seats = Array.from({ length: MAX_GROUP_SEATS + 1 }, (_, n) => seat(n));
    expect(codes(seatMap(value), mapOf(seats))).toEqual(['too_long']);
    expect(codes(cappedList(value, 3), [1, 2, 3, 4])).toEqual(['too_long']);
    expect(codes(cappedList(value, 3), 'abc')).toEqual(['type']);
    const known = [...CURRENCY_EXPONENTS.keys()];
    expect(codes(currencyMap(value), mapOf([...known, 'XXX']))).toEqual(['too_long']);
    expect(read).toBe(0);
    expect(codes(seatMap(value), mapOf(seats.slice(1)))).toEqual([]);
    expect(codes(currencyMap(value), mapOf(known))).toEqual([]);
    expect(codes(cappedList(value, 3), [1, 2, 3])).toEqual([]);
    expect(read).toBe(MAX_GROUP_SEATS + known.length + 3);
  });

  it('takes any JSON object, and nothing else, as an op state envelope', () => {
    expect(codes(jsonObject, { a: 1 })).toEqual([]);
    expect(codes(jsonObject, [1])).toEqual(['type']);
    expect(codes(jsonObject, null)).toEqual(['type']);
    expect(isObject({})).toBe(true);
    expect(isObject('x')).toBe(false);
  });

  it('tells whether values are all different', () => {
    expect(allDifferent(['a', 'b'])).toBe(true);
    expect(allDifferent(['a', 'a'])).toBe(false);
  });

  it('starts every version at 1', () => {
    expect([ENGINE_VERSION, SCHEMA_VERSION, ENGINE_VERSIONS]).toEqual([1, 1, [1]]);
  });
});
