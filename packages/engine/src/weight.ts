import { isObject } from './json';
import { MAX_GROUP_SEATS } from './text/normalize';

/** The number of keys of a JSON object; 0 for anything else. */
function keyCount(value: unknown): number {
  return isObject(value) ? Object.keys(value).length : 0;
}

/** A raw list; empty for anything that is not one. */
function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The number of seats a raw split lists: its seats array, or else the keys of its input map. */
function splitSeats(split: unknown): number {
  const input = isObject(split) ? split['in'] : null;
  if (!isObject(input)) return 0;
  return Array.isArray(input['seats']) ? input['seats'].length : keyCount(input);
}

/** The seats of a raw bill: the widest of its owed map, its split and the split a conversion keeps. */
function billSeats(state: Record<string, unknown>): number {
  const fx = isObject(state['fx']) ? state['fx'] : {};
  return Math.max(keyCount(state['owed']), splitSeats(state['split']), splitSeats(fx['split0']));
}

/**
 * The sync weight of one pushed op (spec 8.5, S12): 1 plus its item lines times the seats on the
 * bill. The Worker checks a request's total before validating anything, so this reads raw input
 * and never throws; the phone pages its outbox with the same function. The seats are the widest
 * of the owed map, the split's seats and any line's claims, and at least one, so a state that
 * hides its seats from owed (never a valid one) still weighs what it costs to read. The lines and
 * the split a conversion keeps (fx.items0, fx.split0) count too.
 */
export function syncWeight(state: unknown): number {
  if (!isObject(state)) return 1;
  const items = state['items'];
  const fx = isObject(state['fx']) ? state['fx'] : {};
  const lines = [...listOf(isObject(items) ? items['lines'] : null), ...listOf(fx['items0'])];
  let seats = Math.max(1, billSeats(state));
  for (const line of lines)
    seats = Math.max(seats, keyCount(isObject(line) ? line['claims'] : null));
  return 1 + lines.length * seats;
}

/** Says whether a raw op changes, deletes or brings back a bill that is stored, and does not make a new one. */
function readsBill(op: Record<string, unknown>): boolean {
  const { k, b } = op;
  if (k === 'undo' || k === 'version.restore') return op['ek'] === 'expense';
  return k === 'expense.delete' || (k === 'expense.put' && b !== 0);
}

/**
 * The names one pushed op brings, which SYNC_LIMITS.seats bounds for a request: a bill without lines
 * weighs 1 however many people are on it, and the Worker's time goes by the people. It is the longest
 * of the lists of who owes, who pays and who the split is over, so a bill that hides its people from
 * one of them still counts what it costs. An op on a stored bill reads that one too, which nobody has
 * seen yet, so it counts as the largest there can be; a phone sends each of those alone. Like the
 * weight it reads raw input before anything is validated, never throws, and is the same on both sides.
 */
export function syncNames(op: unknown): number {
  if (!isObject(op)) return 0;
  const state = isObject(op['s']) ? op['s'] : {};
  return Math.max(
    readsBill(op) ? MAX_GROUP_SEATS : 0,
    billSeats(state),
    listOf(state['pay']).length,
  );
}
