import { checkProperty } from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { formatMinor, MAX_MINOR, parseDecimal } from '../../src/money/amount';

const exponentArb = fc.constantFrom(0, 2, 3, 4);
const minorArb = fc.bigInt({ min: -MAX_MINOR, max: MAX_MINOR });

describe('decimals and minor units (spec 7.7, M15)', () => {
  it('reads back every amount within the cap that it writes', () => {
    checkProperty(
      fc.property(
        minorArb,
        exponentArb,
        (minor, exp) => parseDecimal(formatMinor(minor, exp), exp) === minor,
      ),
    );
  });

  it('writes back every canonical decimal it reads', () => {
    checkProperty(
      fc.property(minorArb, exponentArb, (minor, exp) => {
        const text = formatMinor(minor, exp);
        const read = parseDecimal(text, exp);
        return read !== null && formatMinor(read, exp) === text;
      }),
    );
  });

  it('refuses every amount past the cap', () => {
    checkProperty(
      fc.property(
        fc.bigInt({ min: MAX_MINOR + 1n, max: MAX_MINOR * 1000n }),
        fc.boolean(),
        exponentArb,
        (beyond, negative, exp) =>
          parseDecimal(formatMinor(negative ? -beyond : beyond, exp), exp) === null,
      ),
    );
  });
});
