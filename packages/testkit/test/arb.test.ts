import { CURRENCY_EXPONENTS } from '@pitchkin/engine';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  currencyArb,
  entityIdArb,
  SEAT_ID,
  seatIdArb,
  seatsArb,
  totalArb,
  unicodeTextArb,
} from '../src/arb';

const sample = <T>(arbitrary: fc.Arbitrary<T>): T[] =>
  fc.sample(arbitrary, { numRuns: 300, seed: 1 });

describe('the base arbitraries (spec 12.3, 12.11)', () => {
  it('makes seat ids of 10 lower-case Crockford base32 characters', () => {
    for (const id of sample(seatIdArb)) expect(id).toMatch(SEAT_ID);
    expect(SEAT_ID.test('s000000001')).toBe(true);
    expect(SEAT_ID.test('s00000000i')).toBe(false);
  });

  it('makes canonical lower-case UUIDv7 entity ids', () => {
    for (const id of sample(entityIdArb))
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('makes lists of different seats within the asked bounds', () => {
    for (const seats of sample(seatsArb(1, 50))) {
      expect(seats.length).toBeGreaterThanOrEqual(1);
      expect(seats.length).toBeLessThanOrEqual(50);
      expect(new Set(seats).size).toBe(seats.length);
    }
  });

  it('meets a zero-decimal and a three-decimal currency in every run', () => {
    const exponents = new Set(sample(currencyArb).map((code) => CURRENCY_EXPONENTS.get(code)));
    expect(exponents.has(0)).toBe(true);
    expect(exponents.has(3)).toBe(true);
    expect(exponents.has(undefined)).toBe(false);
  });

  it('makes totals from 1 to 10^13 minor units, often small', () => {
    const totals = sample(totalArb);
    for (const total of totals) {
      expect(Number.isSafeInteger(total)).toBe(true);
      expect(total).toBeGreaterThanOrEqual(1);
      expect(total).toBeLessThanOrEqual(10_000_000_000_000);
    }
    expect(totals.filter((total) => total <= 1000).length).toBeGreaterThan(totals.length / 4);
  });

  it('makes text with lone surrogates, controls and bidi characters among the rest', () => {
    const texts = sample(unicodeTextArb);
    const lone = (text: string): boolean =>
      [...text].some((char) => {
        const code = char.codePointAt(0) as number;
        return code >= 0xd800 && code <= 0xdfff;
      });
    expect(texts.some(lone)).toBe(true);
    expect(texts.some((text) => text.includes('\u{202E}'))).toBe(true);
    expect(texts.some((text) => text.includes('\u{200D}'))).toBe(true);
  });
});
