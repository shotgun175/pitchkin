import { isObject } from './json';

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
  let seats = Math.max(
    1,
    keyCount(state['owed']),
    splitSeats(state['split']),
    splitSeats(fx['split0']),
  );
  for (const line of lines)
    seats = Math.max(seats, keyCount(isObject(line) ? line['claims'] : null));
  return 1 + lines.length * seats;
}
