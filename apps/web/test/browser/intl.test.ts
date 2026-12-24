import { CURRENCY_EXPONENTS } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { formatCount, formatDay, formatMoney, formatWhen } from '../../src/lib/i18n/intl.ts';

/** The digits of each language here, from 0 to 9. */
const ZEROS = ['0', '\u{660}'];
/** Reads the digits of a text, whatever the language writes them with. */
const digits = (text: string): string =>
  [...text]
    .map((sign) => {
      for (const zero of ZEROS) {
        const value = (sign.codePointAt(0) ?? 0) - (zero.codePointAt(0) ?? 0);
        if (value >= 0 && value <= 9) return String(value);
      }
      return '';
    })
    .join('');
/** The sign before the decimals, as the browser itself names it. */
const decimalOf = (locale: string): string =>
  new Intl.NumberFormat(locale, { minimumFractionDigits: 1 })
    .formatToParts(1)
    .find((part) => part.type === 'decimal')?.value ?? '';
/** Splits an amount into the digits before and after the decimal sign. */
const split = (text: string, locale: string): string[] => text.split(decimalOf(locale)).map(digits);
/** How many decimals an amount in English shows. */
const decimals = (text: string): number => /\.(\d+)$/.exec(text.trim())?.[1]?.length ?? 0;

describe('money', () => {
  it.each([
    ['en-US', '$1,234,567.89'],
    ['de-DE', '1.234.567,89\u{A0}$'],
    ['fr-FR', '1\u{202F}234\u{202F}567,89\u{A0}$US'],
    ['pt-BR', 'US$\u{A0}1.234.567,89'],
    ['en-IN', '$12,34,567.89'],
    ['ja-JP', '$1,234,567.89'],
    ['ar-EG', null],
  ])('in %s has the right digits', (locale, whole) => {
    const shown = formatMoney(123_456_789n, 'USD', locale);
    expect(split(shown, locale)).toEqual(['1234567', '89']);
    if (whole !== null) expect(shown).toBe(whole);
  });

  it('has as many decimals as the currency', () => {
    expect(formatMoney(1234n, 'JPY', 'en-US')).toBe('\u{A5}1,234');
    expect(digits(formatMoney(1_234_567n, 'BHD', 'en-US'))).toBe('1234567');
    expect(decimals(formatMoney(1_234_567n, 'BHD', 'en-US'))).toBe(3);
  });

  it.each<[string, bigint, string]>([
    ['HUF', 123_456n, '1,234.56'],
    ['IDR', 123_456n, '1,234.56'],
    ['COP', 123_456n, '1,234.56'],
    ['IQD', 1_234_567n, '1,234.567'],
  ])('keeps the decimals of %s, which the browser would hide', (code, minor, shown) => {
    expect(formatMoney(minor, code, 'en-US')).toContain(shown);
  });

  it('shows the decimals of the table for every currency', () => {
    const wrong = [...CURRENCY_EXPONENTS].filter(
      ([code, exponent]) => decimals(formatMoney(123_456_789n, code, 'en-US')) !== exponent,
    );
    expect(CURRENCY_EXPONENTS.size).toBeGreaterThan(150);
    expect(wrong).toEqual([]);
  });

  it('keeps every digit of the largest number, and the sign', () => {
    expect(formatMoney(9_007_199_254_740_991n, 'USD', 'en-US')).toBe('$90,071,992,547,409.91');
    expect(formatMoney(90_071_992_547_409_919n, 'USD', 'en-US')).toBe('$900,719,925,474,099.19');
    expect(formatMoney(-5n, 'USD', 'en-US')).toBe('-$0.05');
  });

  it.each([
    ['XXQ', 'XXQ \u{2026}'],
    ['usd', 'usd \u{2026}'],
    ['XTS', 'XTS \u{2026}'],
    ['', '\u{2026}'],
    ['constructor', 'constructor \u{2026}'],
  ])('shows no number for the code %j, whose decimals nobody knows', (code, shown) => {
    expect(formatMoney(1234n, code, 'en-US')).toBe(shown);
  });
});

describe('a day', () => {
  it('stays the same day where the clock is 14 hours ahead', () => {
    // The browser of these tests is there; vitest.config.ts puts it there.
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('Pacific/Kiritimati');
    expect(formatDay('2026-03-08', 'en-US')).toBe('March 8, 2026');
    expect(formatDay('2026-12-31', 'de-DE')).toBe('31. Dezember 2026');
  });

  it.each(['', '2026-02-30', '2026-13-01', '2026-3-8', 'today', '2026-03-08T00:00'])(
    'is three dots for %j, which is none',
    (day) => {
      expect(formatDay(day, 'en-US')).toBe('\u{2026}');
    },
  );
});

describe('when something was', () => {
  const NOW = Date.UTC(2026, 2, 8, 3, 4);
  const ago = (seconds: number): string => formatWhen(NOW - seconds * 1000, NOW, 'en');

  it('is told in words within the hour', () => {
    expect(ago(0)).toBe('just now');
    expect(ago(59)).toBe('just now');
    expect(ago(60)).toMatch(/^1 min\.? ago$/);
    expect(ago(5 * 60 + 59)).toMatch(/^5 min\.? ago$/);
    expect(ago(59 * 60 + 59)).toMatch(/^59 min\.? ago$/);
  });

  it('is a date and a time after that, by the clock of the phone', () => {
    expect(ago(3600).replaceAll('\u{202F}', ' ')).toBe('Mar 8, 2026, 4:04 PM');
  });

  it.each([Number.NaN, Infinity, 9e15])('is three dots for %j, which is no time', (at) => {
    expect(formatWhen(at, NOW, 'en')).toBe('\u{2026}');
  });

  it('is not in the future because a clock runs a little ahead', () => {
    expect(ago(-59)).toBe('just now');
    expect(ago(-3600)).toContain('2026');
  });

  it('is in the language, and in English for one that has no words of its own', () => {
    expect(formatWhen(NOW, NOW, 'en-XA')).toMatch(/^\[.*\]$/);
    expect(formatWhen(NOW, NOW, 'en-GB')).toBe('just now');
    expect(formatWhen(NOW - 300_000, NOW, 'de')).toContain('5 Min');
  });
});

it('counts the way of the language', () => {
  expect(formatCount(12_345, 'en-US')).toBe('12,345');
  expect(formatCount(12_345, 'de-DE')).toBe('12.345');
});
