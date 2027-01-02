import { EngineError } from '../errors';
import type { ExpenseState } from '../schemas/expense';
import type { PaymentState } from '../schemas/states';

/** Minor units per seat per currency, {currency: {seat: minor}}, with zero entries dropped (spec 7.9). */
export type Effect = Record<string, Record<string, number>>;

/** Adds minor units to some seats in one currency, dropping zeros; each result must stay a safe integer. */
function addRow(target: Effect, cur: string, units: Iterable<readonly [string, number]>): void {
  const row = target[cur] ?? {};
  for (const [seat, n] of units) {
    const value = (row[seat] ?? 0) + n;
    if (!Number.isSafeInteger(value)) throw new EngineError('overflow');
    if (value === 0) delete row[seat];
    else row[seat] = value;
  }
  // Once for the whole row: after each seat, this would take time that grows with the square of them.
  if (Object.keys(row).length === 0) delete target[cur];
  else target[cur] = row;
}

/** Adds n minor units to one seat in one currency, dropping zeros; the result must stay a safe integer. */
export function addUnits(target: Effect, cur: string, seat: string, n: number): void {
  addRow(target, cur, [[seat, n]]);
}

/** Adds every entry of an effect, times a sign, into a target. */
export function addEffect(target: Effect, effect: Effect, sign: 1 | -1): void {
  for (const [cur, seats] of Object.entries(effect))
    addRow(
      target,
      cur,
      Object.entries(seats).map(([seat, n]) => [seat, sign * n]),
    );
}

/** The change from one effect to another: after minus before, either side possibly absent. */
export function deltaOf(before: Effect | null, after: Effect | null): Effect {
  const delta: Effect = {};
  if (after !== null) addEffect(delta, after, 1);
  if (before !== null) addEffect(delta, before, -1);
  return delta;
}

/**
 * An expense's effect: what each seat paid minus what it owes, negated for a refund, and the
 * signed net values themselves for an imported net row (spec 7.9). It reads the state's own
 * payers and owed amounts, so it holds for every split method.
 */
export function expenseEffect(state: ExpenseState): Effect {
  const effect: Effect = {};
  if (state.split.m === 'net') {
    addRow(effect, state.cur, Object.entries(state.split.in));
    return effect;
  }
  const sign = state.ref === 1 ? -1 : 1;
  addRow(effect, state.cur, [
    ...state.pay.map(({ s, a }) => [s, sign * a] as const),
    ...Object.entries(state.owed).map(([seat, n]) => [seat, -sign * n] as const),
  ]);
  return effect;
}

/** A payment's effect: plus the amount for the payer, minus it for the receiver (spec 7.9). */
export function paymentEffect(state: PaymentState): Effect {
  const effect: Effect = {};
  addUnits(effect, state.cur, state.from, state.a);
  addUnits(effect, state.cur, state.to, -state.a);
  return effect;
}
