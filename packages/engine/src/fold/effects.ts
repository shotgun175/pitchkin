import { EngineError } from '../errors';
import type { ExpenseState } from '../schemas/expense';
import type { PaymentState } from '../schemas/states';

/** Minor units per seat per currency, {currency: {seat: minor}}, with zero entries dropped (spec 7.9). */
export type Effect = Record<string, Record<string, number>>;

/** Adds n minor units to one seat in one currency, dropping zeros; the result must stay a safe integer. */
export function addUnits(target: Effect, cur: string, seat: string, n: number): void {
  const row = target[cur] ?? {};
  const value = (row[seat] ?? 0) + n;
  if (!Number.isSafeInteger(value)) throw new EngineError('overflow');
  if (value === 0) delete row[seat];
  else row[seat] = value;
  if (Object.keys(row).length === 0) delete target[cur];
  else target[cur] = row;
}

/** Adds every entry of an effect, times a sign, into a target. */
export function addEffect(target: Effect, effect: Effect, sign: 1 | -1): void {
  for (const [cur, seats] of Object.entries(effect)) {
    for (const [seat, n] of Object.entries(seats)) addUnits(target, cur, seat, sign * n);
  }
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
    for (const [seat, n] of Object.entries(state.split.in)) addUnits(effect, state.cur, seat, n);
    return effect;
  }
  const sign = state.ref === 1 ? -1 : 1;
  for (const payer of state.pay) addUnits(effect, state.cur, payer.s, sign * payer.a);
  for (const [seat, n] of Object.entries(state.owed)) addUnits(effect, state.cur, seat, -sign * n);
  return effect;
}

/** A payment's effect: plus the amount for the payer, minus it for the receiver (spec 7.9). */
export function paymentEffect(state: PaymentState): Effect {
  const effect: Effect = {};
  addUnits(effect, state.cur, state.from, state.a);
  addUnits(effect, state.cur, state.to, -state.a);
  return effect;
}
