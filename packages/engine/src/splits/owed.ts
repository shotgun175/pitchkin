import { ratio, type Rational } from '../money/rational';
import { allocate, bySeatId } from '../money/round';
import type { ExpenseState, Split } from '../schemas/expense';
import type { Issue } from '../schemas/issues';

/** Owed amounts, or the issues that stop them from being computed. */
export type OwedResult =
  | { readonly ok: true; readonly owed: Readonly<Record<string, number>> }
  | { readonly ok: false; readonly issues: readonly Issue[] };

/** Exact shares of an equal split: the total over the listed seats, each the same (spec 7.8). */
export function equalShares(total: bigint, seats: readonly string[]): Map<string, Rational> {
  const each = ratio(total, BigInt(seats.length));
  return new Map(seats.map((seat) => [seat, each]));
}

/**
 * Exact shares of a shares split, pro rata to each seat's weight, all over one denominator, the sum of the
 * weights; null when no weight is above zero.
 */
export function weightedShares(
  total: bigint,
  weights: Readonly<Record<string, number>>,
): Map<string, Rational> | null {
  let sum = 0n;
  for (const weight of Object.values(weights)) sum += BigInt(weight);
  if (sum === 0n) return null;
  return new Map(
    Object.entries(weights).map(([seat, weight]) => [seat, { n: total * BigInt(weight), d: sum }]),
  );
}

/**
 * Each seat's owed amount by the rounding rule (spec 7.7). The engine skeleton computes the
 * equal and shares methods; every other method answers method_not_supported until piece 2.
 * Amounts arrive and leave as safe integers; the arithmetic between is BigInt.
 * Call it with validated input: a total or a split the schemas refuse can throw here.
 */
export function computeOwed(split: Split, tot: number, entityId: string): OwedResult {
  const total = BigInt(tot);
  let shares: Map<string, Rational> | null;
  if (split.m === 'equal') {
    shares = equalShares(total, split.in.seats);
  } else if (split.m === 'shares') {
    shares = weightedShares(total, split.in);
    if (shares === null) return { ok: false, issues: [{ path: 'split.in', code: 'shares_zero' }] };
  } else {
    return { ok: false, issues: [{ path: 'split.m', code: 'method_not_supported' }] };
  }
  const owed = allocate(total, shares, entityId);
  return {
    ok: true,
    owed: Object.fromEntries([...owed].map(([seat, units]) => [seat, Number(units)])),
  };
}

/** The parts of a bill whose shape the schema knows but nothing checks yet. */
const UNCHECKED_FIELDS = ['fx', 'rec', 'bundle'] as const;

/**
 * The money recheck the Worker runs on every expense write and the phone runs before sending
 * (spec 7.7): the payers add up to the total, and owed equals the engine's own result seat by
 * seat. A refund answers refund_not_supported until piece 2, and a conversion, a recurrence or a
 * bundle on a bill answers field_not_supported until the piece that checks it, so no bill can pose
 * as converted or recurring.
 */
export function checkExpense(state: ExpenseState, entityId: string): readonly Issue[] {
  const early = UNCHECKED_FIELDS.filter((field) => state[field] !== undefined);
  if (early.length > 0) return early.map((path) => ({ path, code: 'field_not_supported' }));
  if (state.ref === 1) return [{ path: 'ref', code: 'refund_not_supported' }];
  const computed = computeOwed(state.split, state.tot, entityId);
  if (!computed.ok) return computed.issues;
  let paid = 0n;
  for (const payer of state.pay) paid += BigInt(payer.a);
  if (paid !== BigInt(state.tot)) return [{ path: 'pay', code: 'pay_sum' }];
  const seats = [...new Set([...Object.keys(computed.owed), ...Object.keys(state.owed)])].sort(
    bySeatId,
  );
  const wrong = seats.find((seat) => computed.owed[seat] !== state.owed[seat]);
  return wrong === undefined ? [] : [{ path: `owed.${wrong}`, code: 'owed_mismatch' }];
}
