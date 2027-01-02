import { EngineError } from '../errors';

/** An exact fraction n/d with d above zero (spec 7.7). Only ratio and addRational give lowest terms. */
export type Rational = { readonly n: bigint; readonly d: bigint };

/** The greatest common divisor of two non-negative integers. */
function gcd(a: bigint, b: bigint): bigint {
  let x = a;
  let y = b;
  while (y !== 0n) {
    const rest = x % y;
    x = y;
    y = rest;
  }
  return x;
}

/** Makes n/d in lowest terms with a positive denominator; a zero denominator breaks the contract. */
export function ratio(n: bigint, d: bigint): Rational {
  if (d === 0n) throw new EngineError('bad_shares');
  const sign = d < 0n ? -1n : 1n;
  const common = gcd(n < 0n ? -n : n, d < 0n ? -d : d);
  return { n: (sign * n) / common, d: (sign * d) / common };
}

/** Adds two fractions exactly. */
export function addRational(a: Rational, b: Rational): Rational {
  return ratio(a.n * b.d + b.n * a.d, a.d * b.d);
}

/** Rounds toward minus infinity. */
export function floorOf(value: Rational): bigint {
  const quotient = value.n / value.d;
  return value.n % value.d < 0n ? quotient - 1n : quotient;
}

/** Orders two fractions: negative, zero or positive, like a sort comparator. */
export function compareRational(a: Rational, b: Rational): number {
  const [left, right] = a.d === b.d ? [a.n, b.n] : [a.n * b.d, b.n * a.d];
  return left < right ? -1 : left > right ? 1 : 0;
}
