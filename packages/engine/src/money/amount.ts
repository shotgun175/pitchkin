/** The largest total, in minor units: 10^13, inside JavaScript's safe integers (spec 7.7). */
export const MAX_MINOR = 10_000_000_000_000n;

/** The same cap as a number, for the schemas that read JSON numbers. */
export const MAX_AMOUNT = 10_000_000_000_000;

/** A decimal with an optional minus, no leading zeros, and digits after an optional dot. */
const DECIMAL = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;

/** Says whether an amount in minor units is within the cap on either side of zero. */
export function withinCap(minor: bigint): boolean {
  return minor >= -MAX_MINOR && minor <= MAX_MINOR;
}

/**
 * Reads a decimal such as "10.01" into minor units for a currency exponent (spec 7.7, M15).
 * Returns null for anything else: more decimals than the exponent, exponents, spaces, a plus
 * sign, "-0", leading zeros, or an amount past the cap. Never goes through a float.
 */
export function parseDecimal(text: string, exp: number): bigint | null {
  const match = DECIMAL.exec(text);
  if (match === null) return null;
  const negative = match[1] === '-';
  const whole = match[2] as string;
  const fraction = match[3] ?? '';
  if (fraction.length > exp) return null;
  const magnitude = BigInt(`${whole}${fraction.padEnd(exp, '0')}`);
  if (negative && magnitude === 0n) return null;
  const minor = negative ? -magnitude : magnitude;
  return withinCap(minor) ? minor : null;
}

/** Writes minor units as the canonical decimal for an exponent: "10.01", "-0.05", "1000". */
export function formatMinor(minor: bigint, exp: number): string {
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(exp + 1, '0');
  const whole = digits.slice(0, digits.length - exp);
  const fraction = digits.slice(digits.length - exp);
  return `${negative ? '-' : ''}${whole}${exp > 0 ? `.${fraction}` : ''}`;
}
