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
import { graphemeCount, LIMITS, MAX_GROUP_SEATS, utf8Length } from '../../src/text/normalize';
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
    expect(codes(text('line', 40), family.repeat(25))).toEqual([]);
    const one = (joined: number): string => `\u{1F468}${'\u{200D}\u{1F468}'.repeat(joined)}`;
    expect([utf8Length(one(90)), codes(text('line', 40), one(90))]).toEqual([634, []]);
    expect([utf8Length(one(91)), codes(text('line', 40), one(91))]).toEqual([641, ['too_long']]);
  });

  it('bounds every text in bytes: 16 for each grapheme of a line, 4 in notes and comments', () => {
    // U+1100 takes 3 bytes, and any number of it after another is one grapheme.
    const jamo = (bytes: number): string => '\u{1100}'.repeat(bytes / 3);
    const most = { groupName: 960, seatName: 640, household: 480, description: 1_920, item: 1_280 };
    for (const [name, bytes] of Object.entries(most)) {
      const line = text('line', LIMITS[name as keyof typeof most]);
      const fits = jamo(bytes - (bytes % 3)) + 'x'.repeat(bytes % 3);
      expect([utf8Length(fits), codes(line, fits)], name).toEqual([bytes, []]);
      expect(codes(line, `${fits}x`), name).toEqual(['too_long']);
    }
    for (const [limit, bytes] of [
      [LIMITS.note, 8_000],
      [LIMITS.comment, 4_000],
    ] as const) {
      const fits = jamo(bytes - (bytes % 3)) + 'x'.repeat(bytes % 3);
      expect(codes(text('multiline', limit), fits)).toEqual([]);
      expect(codes(text('multiline', limit), `${fits}x`)).toEqual(['too_long']);
      // As many letters of any script as the limit says, and as many emoji of one code point.
      for (const letter of ['x', '\u{4E2D}', '\u{1F600}'])
        expect(codes(text('multiline', limit), letter.repeat(limit))).toEqual([]);
    }
  });

  it('measures the text that is stored, not the text that was typed', () => {
    // A Korean syllable is 9 bytes when it is typed in three parts, and 3 together.
    const typed = '\u{1112}\u{1161}\u{11AB}'.repeat(LIMITS.comment);
    expect(utf8Length(typed)).toBe(9_000);
    expect(codes(text('multiline', LIMITS.comment), `${typed}  `)).toEqual([]);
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
        const most = kind === 'line' ? limit * 32 : limit * 8;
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

  it('keeps 18 of the longest standard emoji in a name, and 40 of the ones people use', () => {
    // A kiss between two people with skin tones is 35 bytes, the longest standard sequence.
    const kiss =
      '\u{1F469}\u{1F3FD}\u{200D}\u{2764}\u{FE0F}\u{200D}\u{1F48B}\u{200D}\u{1F468}\u{1F3FD}';
    expect([kiss.length, graphemeCount(kiss)]).toEqual([15, 1]);
    expect(utf8Length(kiss)).toBe(35);
    expect(codes(text('line', 40), kiss.repeat(18))).toEqual([]);
    expect(codes(text('line', 40), kiss.repeat(19))).toEqual(['too_long']);
    // A thumb with a skin tone and a flag are 8 bytes, a heart 6.
    for (const emoji of ['\u{1F44D}\u{1F3FD}', '\u{1F1FA}\u{1F1F8}', '\u{2764}\u{FE0F}'])
      expect(codes(text('line', 40), emoji.repeat(40))).toEqual([]);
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
