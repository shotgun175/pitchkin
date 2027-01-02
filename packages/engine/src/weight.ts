import { isObject } from './json';
import { BYTES_PER_GRAPHEME, LIMITS, MAX_GROUP_SEATS, utf8Length } from './text/normalize';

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

/** Says whether a kind of op brings back what an earlier op of the same thing had. */
const bringsBack = (k: unknown): boolean => k === 'undo' || k === 'version.restore';

/** Says whether a raw op changes, deletes or brings back a bill that is stored, and does not make a new one. */
function readsBill(op: Record<string, unknown>): boolean {
  const { k, b } = op;
  if (bringsBack(k)) return op['ek'] === 'expense';
  return k === 'expense.delete' || (k === 'expense.put' && b !== 0);
}

/** What any op counts in names, as it costs about as much as 20 names before its bill or text does. */
const NAMES_PER_OP = 20;

/** So many bytes of text count as one name: to clean and measure them takes about as long. */
const BYTES_PER_NAME = 32;

/**
 * The most bytes one text counts: three for each of the units that the longest may have before it is
 * cleaned. What is longer is refused for that, by its length alone, and a phone is told so.
 */
const MOST_TEXT_BYTES = 2 * LIMITS.note * BYTES_PER_GRAPHEME.multiline * 3;

/** The longest text of a stored bill or comment, in names, which an op reads that brings it back. */
const STORED_TEXT: ReadonlyMap<unknown, number> = new Map([
  ['expense', (LIMITS.note * BYTES_PER_GRAPHEME.multiline) / BYTES_PER_NAME],
  ['comment', (LIMITS.comment * BYTES_PER_GRAPHEME.multiline) / BYTES_PER_NAME],
]);

/** The names of a raw split: those it is over, or those with an amount of their own. */
function splitNames(split: unknown): number {
  const input = isObject(split) ? split['in'] : null;
  return Math.max(splitSeats(split), isObject(input) ? keyCount(input['adj']) : 0);
}

/** The bytes of the texts in a raw part of an op: a state, a patch, an item line or a seat. */
function textBytes(part: unknown): number {
  if (!isObject(part)) return 0;
  const texts = ['name', 'hh', 'd', 'notes', 'text'].map((key) => part[key]);
  return texts.reduce<number>(
    (sum, t) => sum + (typeof t === 'string' ? Math.min(utf8Length(t), MOST_TEXT_BYTES) : 0),
    0,
  );
}

/**
 * What one pushed op brings, in names, which SYNC_LIMITS.seats bounds for a request: a bill without
 * lines weighs 1 however many people are on it, and the Worker's time goes by the people and by the
 * text. One sum holds all of it, so that no mixture is dearer than the dearest thing alone. The names
 * are the longest of the lists of who owes, who pays and who a split is over, so a bill that hides its
 * people from one of them still counts what it costs. Each item line is one more, and so are each 32
 * bytes of text and a fixed part for any op. An op on a stored bill reads that one too, which nobody
 * has seen yet, so it counts as the largest there can be, and with the longest text when it brings it
 * back. What else stands in a group, the balances above all, is not in it. Like the weight this reads
 * raw input before anything is validated, never throws, and is the same on both sides. The largest op
 * that is valid stays below the limit, so a phone can send each.
 */
export function syncNames(op: unknown): number {
  if (!isObject(op)) return 0;
  const { k, ek, s, p, create } = op;
  const state = isObject(s) ? s : isObject(p) ? p : {};
  const { items, fx, defSplit } = state;
  const before = isObject(fx) ? fx : {};
  const lines = [...listOf(isObject(items) ? items['lines'] : null), ...listOf(before['items0'])];
  const names = Math.max(
    readsBill(op) ? MAX_GROUP_SEATS : 0,
    keyCount(state['owed']),
    listOf(state['pay']).length,
    splitNames(state['split']),
    splitNames(before['split0']),
    keyCount(isObject(defSplit) ? defSplit['w'] : null),
  );
  const parts = [state, isObject(create) ? create['seat'] : null, ...lines];
  const bytes = parts.reduce<number>((sum, part) => sum + textBytes(part), 0);
  const stored = bringsBack(k) ? (STORED_TEXT.get(ek) ?? 0) : 0;
  return NAMES_PER_OP + names + lines.length + Math.floor(bytes / BYTES_PER_NAME) + stored;
}
