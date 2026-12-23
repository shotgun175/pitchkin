import { describe, expect, it } from 'vitest';
import {
  CURRENCY_EXPONENTS,
  CURRENCY_LIST_DATE,
  currencyExponent,
} from '../../src/money/currencies';

describe('the pinned ISO 4217 table (spec 7.7)', () => {
  it('holds every code of list one that has a numeric minor unit, as published 2026-09-17', () => {
    expect(CURRENCY_LIST_DATE).toBe('2026-09-17');
    expect(CURRENCY_EXPONENTS.size).toBe(165);
    const values = [...CURRENCY_EXPONENTS.values()];
    expect([0, 2, 3, 4].map((exp) => values.filter((value) => value === exp).length)).toEqual([
      17, 139, 7, 2,
    ]);
  });

  it('puts exactly these codes at 0, 3 and 4 decimals, so every other code has 2', () => {
    // Read from the list SIX published on 2026-09-17 (list-one.xml, CcyMnrUnts), not from the table.
    const codesAt = (exponent: number): string =>
      [...CURRENCY_EXPONENTS]
        .filter(([, exp]) => exp === exponent)
        .map(([code]) => code)
        .sort()
        .join(' ');
    expect(codesAt(0)).toBe('BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF');
    expect(codesAt(3)).toBe('BHD IQD JOD KWD LYD OMR TND');
    expect(codesAt(4)).toBe('CLF UYW');
  });

  it('gives the exponents spec 7.7 names, and nothing for other codes', () => {
    expect(currencyExponent('USD')).toBe(2);
    expect(currencyExponent('EUR')).toBe(2);
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('KWD')).toBe(3);
    expect(currencyExponent('CLF')).toBe(4);
    expect(currencyExponent('XAU')).toBeNull();
    expect(currencyExponent('BGN')).toBeNull();
    expect(currencyExponent('usd')).toBeNull();
  });

  it('lists only three upper-case letters per code', () => {
    for (const code of CURRENCY_EXPONENTS.keys()) expect(code).toMatch(/^[A-Z]{3}$/);
  });
});
