import { CURRENCY_EXPONENTS, MAX_AMOUNT, type ExpenseState, type Split } from '@pitchkin/engine';
import fc from 'fast-check';
import { billState } from './bill';

/** A seat or item-line id: 10 characters of lower-case Crockford base32 (spec 7.1). */
export const SEAT_ID = /^[0-9a-hjkmnp-tv-z]{10}$/;

/**
 * A seat id. One draw in five is all digits and below 2^32, the form JavaScript objects list
 * before every other key whatever order they were added in, so no test can lean on key order.
 */
export const seatIdArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 4, arbitrary: fc.stringMatching(SEAT_ID) },
  { weight: 1, arbitrary: fc.integer({ min: 1_000_000_000, max: 4_294_967_294 }).map(String) },
);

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
  '\u{AD}',
  '\u{34F}',
  '\u{1160}',
  '\u{17B5}',
  '\u{2063}',
  '\u{2800}',
  '\u{3164}',
  '\u{1BCA0}',
  '\u{E0FFF}',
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

/** A split the engine skeleton computes: equal or shares. */
export type SkeletonSplit = Extract<Split, { m: 'equal' | 'shares' }>;

/** A share weight in thousandths: often 0 or one whole share, otherwise anything up to 100 shares. */
const weightArb = fc.oneof(
  fc.constant(0),
  fc.constant(1_000),
  fc.integer({ min: 0, max: 100_000 }),
);

/** An equal split over 1 to maxSeats seats, or a shares split with at least one share above zero (spec 7.8). */
export function splitArb(maxSeats: number): fc.Arbitrary<SkeletonSplit> {
  const equal = seatsArb(1, maxSeats).map((seats): SkeletonSplit => ({
    m: 'equal',
    in: { seats },
  }));
  const shares = seatsArb(1, maxSeats).chain((seats) =>
    fc
      .array(weightArb, { minLength: seats.length, maxLength: seats.length })
      .map((weights): SkeletonSplit => {
        const fixed = weights.some((weight) => weight > 0) ? weights : [1_000, ...weights.slice(1)];
        return {
          m: 'shares',
          in: Object.fromEntries(seats.map((seat, index) => [seat, fixed[index] ?? 0])),
        };
      }),
  );
  return fc.oneof(equal, shares);
}

/** A valid bill and the entity id its owed amounts were computed for. */
export type BillCase = { readonly entityId: string; readonly state: ExpenseState };

/** The seats a skeleton split lists. */
function seatsOf(split: SkeletonSplit): string[] {
  return split.m === 'equal' ? [...split.in.seats] : Object.keys(split.in);
}

/**
 * A valid bill: an equal or shares split over up to 50 seats, paid by 1 to 4 seats whose amounts
 * add up (spec 12.3). The payers are drawn from the split's own seats and from outsiders alike,
 * so a seat often both pays and owes, as the person who paid for a shared meal does.
 */
export const billArb: fc.Arbitrary<BillCase> = fc
  .tuple(
    entityIdArb,
    totalArb,
    splitArb(50),
    currencyArb,
    seatsArb(1, 4),
    fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
  )
  .chain(([entityId, tot, split, cur, outsiders, picks]) => {
    const pool = [...new Set([...seatsOf(split), ...outsiders])];
    const payers = [...new Set(picks.map((pick) => pool[pick % pool.length] as string))];
    const count = Math.min(payers.length, tot);
    const cuts =
      count === 1
        ? fc.constant<number[]>([])
        : fc.uniqueArray(fc.integer({ min: 1, max: tot - 1 }), {
            minLength: count - 1,
            maxLength: count - 1,
          });
    return cuts.map((points): BillCase => {
      const edges = [0, ...[...points].sort((a, b) => a - b), tot];
      const pay = payers
        .slice(0, count)
        .map((s, index) => ({ s, a: (edges[index + 1] as number) - (edges[index] as number) }));
      return { entityId, state: billState(entityId, { tot, split, pay, cur }) };
    });
  });
