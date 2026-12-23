import { CURRENCY_EXPONENTS, MAX_AMOUNT } from '@pitchkin/engine';
import fc from 'fast-check';

/** A seat or item-line id: 10 characters of lower-case Crockford base32 (spec 7.1). */
export const SEAT_ID = /^[0-9a-hjkmnp-tv-z]{10}$/;

/** A seat id. */
export const seatIdArb: fc.Arbitrary<string> = fc.stringMatching(SEAT_ID);

/** A UUIDv7 entity id, canonical and lower case. */
export const entityIdArb: fc.Arbitrary<string> = fc.uuid({ version: 7 });

/** Between min and max different seat ids. */
export function seatsArb(min: number, max: number): fc.Arbitrary<string[]> {
  return fc.uniqueArray(seatIdArb, { minLength: min, maxLength: max });
}

const CODES = [...CURRENCY_EXPONENTS.keys()];
const ZERO_DECIMAL = CODES.filter((code) => CURRENCY_EXPONENTS.get(code) === 0);
const THREE_DECIMAL = CODES.filter((code) => CURRENCY_EXPONENTS.get(code) === 3);

/** A currency from the pinned table; a zero-decimal and a three-decimal one are each a third of the draws (spec 12.3). */
export const currencyArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...ZERO_DECIMAL),
  fc.constantFrom(...THREE_DECIMAL),
  fc.constantFrom(...CODES),
);

/** A total from 1 to 10^13 minor units, biased toward small values and primes (spec 12.3). */
export const totalArb: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: 1, max: 1_000 }),
  fc.constantFrom(2, 3, 7, 11, 13, 97, 101, 997, 1_009, 10_007, 999_983),
  fc.integer({ min: 1, max: MAX_AMOUNT }),
);

/** Characters normalization must handle: controls, bidi and invisible characters, marks, tags, joiners. */
const AWKWARD = [
  'a',
  'Z',
  ' ',
  '\u{A0}',
  '\u{3000}',
  '\t',
  '\n',
  '\r',
  '\u{2028}',
  '\u{0}',
  '\u{7}',
  '\u{7F}',
  '\u{85}',
  '\u{301}',
  '\u{302}',
  '\u{300}',
  '\u{20DD}',
  '\u{202E}',
  '\u{2066}',
  '\u{200E}',
  '\u{61C}',
  '\u{200B}',
  '\u{2060}',
  '\u{FEFF}',
  '\u{180E}',
  '\u{200C}',
  '\u{200D}',
  '\u{1F3F4}',
  '\u{E0067}',
  '\u{E0062}',
  '\u{E007F}',
  '\u{1F600}',
  '\u{5D0}',
  '\u{627}',
  '\u{915}',
  '\u{94D}',
  '\u{937}',
];

/** Arbitrary Unicode text for the normalization properties (spec 12.3, M22), lone surrogates included. */
export const unicodeTextArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 30 }),
  fc.array(fc.constantFrom(...AWKWARD), { maxLength: 24 }).map((parts) => parts.join('')),
  fc
    .array(
      fc.oneof(
        fc.constantFrom(...AWKWARD),
        fc.integer({ min: 0xd800, max: 0xdfff }).map((unit) => String.fromCharCode(unit)),
      ),
      {
        maxLength: 16,
      },
    )
    .map((parts) => parts.join('')),
);
