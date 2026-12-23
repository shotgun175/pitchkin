import { EngineError } from '../errors';
import { addRational, compareRational, floorOf, ratio, type Rational } from './rational';
import { rotationStart } from './rotation';

/** Orders seat ids by UTF-16 code units, the same on every runtime (never a locale order). */
export function bySeatId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The rounding rule of spec 7.7 (T7), one rule for every method.
 *
 * 1. Each seat's exact share is given (an itemized bill sums a seat's line parts first).
 * 2. Floor each share.
 * 3. Hand the leftover units out one each, largest fractional remainder first.
 * 4. Equal remainders go first to the seat met first when walking the seats sorted by id from
 *    rotationStart(entity id, n), wrapping around; n counts every seat given, zero shares included.
 *
 * The shares must add up to the total exactly; anything else breaks the contract.
 */
export function allocate(
  total: bigint,
  shares: ReadonlyMap<string, Rational>,
  entityId: string,
): Map<string, bigint> {
  const entries = [...shares.entries()].sort(([a], [b]) => bySeatId(a, b));
  if (entries.length === 0) throw new EngineError('no_seats');
  let sum = ratio(0n, 1n);
  for (const [, share] of entries) sum = addRational(sum, share);
  if (sum.d !== 1n || sum.n !== total) throw new EngineError('bad_shares');
  const n = entries.length;
  const start = rotationStart(entityId, n);
  const rows = entries.map(([seat, share], index) => {
    const floor = floorOf(share);
    return {
      seat,
      owed: floor,
      remainder: ratio(share.n - floor * share.d, share.d),
      rank: (index - start + n) % n,
    };
  });
  let leftover = total;
  for (const row of rows) leftover -= row.owed;
  const order = [...rows].sort(
    (a, b) => compareRational(b.remainder, a.remainder) || a.rank - b.rank,
  );
  for (const row of order) {
    if (leftover === 0n) break;
    row.owed += 1n;
    leftover -= 1n;
  }
  return new Map(rows.map((row) => [row.seat, row.owed]));
}
