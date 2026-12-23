import { describe, expect, it } from 'vitest';
import {
  formatMinor,
  MAX_AMOUNT,
  MAX_MINOR,
  parseDecimal,
  withinCap,
} from '../../src/money/amount';

describe('parseDecimal (spec 7.7, M15)', () => {
  it('reads a decimal into minor units for the currency exponent', () => {
    expect(parseDecimal('10.01', 2)).toBe(1001n);
    expect(parseDecimal('10', 2)).toBe(1000n);
    expect(parseDecimal('10.1', 2)).toBe(1010n);
    expect(parseDecimal('1000', 0)).toBe(1000n);
    expect(parseDecimal('5.005', 3)).toBe(5005n);
    expect(parseDecimal('0.0001', 4)).toBe(1n);
    expect(parseDecimal('-0.05', 2)).toBe(-5n);
    expect(parseDecimal('0', 2)).toBe(0n);
  });

  it('refuses more decimals than the currency has, and anything that is not a plain decimal', () => {
    expect(parseDecimal('10.123', 2)).toBeNull();
    expect(parseDecimal('1.5', 0)).toBeNull();
    for (const text of [
      '1e3',
      ' 1',
      '1 ',
      '+1',
      '01',
      '-0',
      '-0.00',
      '1.',
      '.5',
      '1,5',
      '',
      'NaN',
      'Infinity',
      '0x10',
    ]) {
      expect(parseDecimal(text, 2), text).toBeNull();
    }
  });

  it('holds the cap of 10^13 minor units on either side of zero', () => {
    expect(parseDecimal('100000000000.00', 2)).toBe(MAX_MINOR);
    expect(parseDecimal('-100000000000', 2)).toBe(-MAX_MINOR);
    expect(parseDecimal('100000000000.01', 2)).toBeNull();
    expect(withinCap(MAX_MINOR)).toBe(true);
    expect(withinCap(-MAX_MINOR - 1n)).toBe(false);
    expect(BigInt(MAX_AMOUNT)).toBe(MAX_MINOR);
  });
});

describe('formatMinor', () => {
  it('writes the canonical decimal for the exponent', () => {
    expect(formatMinor(1001n, 2)).toBe('10.01');
    expect(formatMinor(-5n, 2)).toBe('-0.05');
    expect(formatMinor(0n, 2)).toBe('0.00');
    expect(formatMinor(7n, 0)).toBe('7');
    expect(formatMinor(5005n, 3)).toBe('5.005');
    expect(formatMinor(1n, 4)).toBe('0.0001');
  });
});
