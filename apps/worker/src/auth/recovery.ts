import type { Rng } from '@pitchkin/engine';
import { sha256 } from './keys';

/** The digits of Crockford's base32: no I, L, O or U. */
const DIGITS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** How many codes an account gets, and the random bytes and digits of each. */
const CODES = 10;
const BYTES = 10;
const LENGTH = 16;

/** Ten bytes as sixteen digits of five bits each. */
function digitsOf(bytes: Uint8Array): string {
  const bits = Array.from(bytes, (byte) => byte.toString(2).padStart(8, '0')).join('');
  const digit = (_: unknown, i: number): string =>
    DIGITS.charAt(Number.parseInt(bits.slice(5 * i, 5 * i + 5), 2));
  return Array.from({ length: LENGTH }, digit).join('');
}

/** Makes ten recovery codes: as they are shown, once, and as they are stored. */
export async function newCodes(
  rng: Rng,
): Promise<{ shown: string[]; hashes: Uint8Array<ArrayBuffer>[] }> {
  const codes = Array.from({ length: CODES }, () => digitsOf(rng.fill(new Uint8Array(BYTES))));
  return {
    shown: codes.map((code) => (code.match(/.{4}/g) ?? []).join('-')),
    hashes: await Promise.all(codes.map(sha256)),
  };
}

/** The hash of a code as a person typed it, or null when it cannot be one. */
export async function hashOfCode(typed: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const code = typed
    .replace(/[\s\p{Pd}\u2212]+/gu, '')
    .toUpperCase()
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1');
  const possible =
    code.length === LENGTH && Array.from(code).every((each) => DIGITS.includes(each));
  return possible ? sha256(code) : null;
}
