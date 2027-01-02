import type { SeatRow } from '@pitchkin/db';
import { addEffect, type Effect } from '@pitchkin/engine';

/** What a group counts against its caps: its names and the currencies it has a balance in. */
export type GroupCounts = { seats: number; currencies: number };

/** A group at one moment, as far as the counts need it. */
type Moment = { active(seat: string): boolean; balances: Effect };

/** Says whether a name counts: an active one always, any other while it has a balance. */
function counts(seat: string, { active, balances }: Moment): boolean {
  return active(seat) || Object.values(balances).some((row) => row[seat] !== undefined);
}

/**
 * Counts the names and the currencies of a group. A name that is not active counts while it has a
 * balance, and the balances name it, so the active names are all of the rows that are needed.
 */
export function countsOf(
  seats: readonly Pick<SeatRow, 'id' | 'status'>[],
  balances: Effect,
): GroupCounts {
  const counted = new Set(seats.filter(({ status }) => status === 'active').map(({ id }) => id));
  for (const row of Object.values(balances)) for (const seat of Object.keys(row)) counted.add(seat);
  return { seats: counted.size, currencies: Object.keys(balances).length };
}

/** The counts after a change, from those before it and the names it touched. */
export function countsAfter(
  count: GroupCounts,
  before: Moment,
  after: Moment,
  touched: Iterable<string>,
): GroupCounts {
  let { seats } = count;
  for (const seat of new Set(touched))
    seats += Number(counts(seat, after)) - Number(counts(seat, before));
  return { seats, currencies: Object.keys(after.balances).length };
}

/** Why a change is refused: it raises a count and leaves it above its cap. A count above may stay. */
export function capReason(
  before: GroupCounts,
  after: GroupCounts,
  caps: GroupCounts,
): 'seat_cap' | 'currency_cap' | null {
  if (after.seats > before.seats && after.seats > caps.seats) return 'seat_cap';
  if (after.currencies > before.currencies && after.currencies > caps.currencies)
    return 'currency_cap';
  return null;
}

/** Balances with a change added, or null when one would pass the whole numbers a phone counts with. */
export function balancesWith(balances: Effect, delta: Effect): Effect | null {
  const next: Effect = { ...balances };
  for (const [cur, row] of Object.entries(delta)) {
    const before = { ...next[cur] };
    if (Object.entries(row).some(([seat, n]) => !Number.isSafeInteger((before[seat] ?? 0) + n)))
      return null;
    next[cur] = before;
  }
  addEffect(next, delta, 1);
  return next;
}
