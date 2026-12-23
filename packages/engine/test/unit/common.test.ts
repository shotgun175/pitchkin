import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { isObject } from '../../src/json';
import {
  allDifferent,
  amount,
  category,
  currency,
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
  signedAmount,
  text,
  timestamp,
} from '../../src/schemas/common';
import { parseWith } from '../../src/schemas/issues';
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

  it('normalizes typed text, then refuses it empty or too long', () => {
    expect(parseWith(text('line', 5), '  Sam   Lee ')).toEqual({
      ok: false,
      issues: [{ path: '', code: 'too_long' }],
    });
    expect(parseWith(text('line', 7), '  Sam   Lee ')).toEqual({ ok: true, value: 'Sam Lee' });
    expect(codes(text('line', 40), ' \u{200B} ')).toEqual(['name_invalid']);
    expect(codes(text('multiline', 10), 3)).toEqual(['type']);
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
