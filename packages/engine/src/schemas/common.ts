import * as v from 'valibot';
import { isObject } from '../json';
import { MAX_AMOUNT } from '../money/amount';
import { CURRENCY_EXPONENTS, currencyExponent } from '../money/currencies';
import {
  BYTES_PER_GRAPHEME,
  graphemeCount,
  isBlank,
  MAX_GROUP_SEATS,
  normalizeText,
  utf8Length,
  type TextKind,
} from '../text/normalize';
import { isCategory } from './categories';
import type { IssueCode } from './issues';

/** A canonical lower-case UUID of any version (groups, entities and files use v7, derived ids v5). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A seat or item-line id: 10 characters of lower-case Crockford base32 (spec 7.1). */
export const SHORT_ID = /^[0-9a-hjkmnp-tv-z]{10}$/;

/** A per-group device alias: the first 16 base64url characters of a SHA-256 (spec 7.3). */
export const DEVICE_ALIAS = /^[A-Za-z0-9_-]{16}$/;

/** A canonical UUID. */
export const entityId = v.pipe(v.string('type'), v.regex(UUID, 'id'));

/** A seat id. */
export const seatId = v.pipe(v.string('type'), v.regex(SHORT_ID, 'seat_id'));

/** Keys valibot's record leaves out without an issue; a map that held one would pass unchecked. */
const SKIPPED_KEYS = ['__proto__', 'prototype', 'constructor'] as const;

/** Says whether a JSON object holds none of the keys valibot's record leaves out. */
function onlyCheckedKeys(input: Record<string, unknown>): boolean {
  return !SKIPPED_KEYS.some((key) => Object.hasOwn(input, key));
}

/** Says whether a JSON object holds at most max keys. */
function atMostKeys(max: number): (input: Record<string, unknown>) => boolean {
  return (input) => Object.keys(input).length <= max;
}

/**
 * A list of at most max entries, each passing the schema given. A longer one answers too_long
 * before any entry is read, so its size costs no CPU. The return type is valibot's own.
 */
export function cappedList<const TItem extends v.GenericSchema>(item: TItem, max: number) {
  return v.pipe(
    v.custom<unknown[]>(Array.isArray, 'type'),
    v.maxLength(max, 'too_long'),
    v.array(item, 'type'),
  );
}

/**
 * A map keyed by seat id (spec 7.6): every key is a seat id and every value passes the schema
 * given. A key valibot would skip answers seat_id like any other malformed key. A map of more
 * seats than a group may have answers too_long before any key is read. The return type is
 * valibot's own.
 */
export function seatMap<const TValue extends v.GenericSchema>(value: TValue) {
  return v.pipe(
    v.custom<Record<string, unknown>>(isObject, 'type'),
    v.check(atMostKeys(MAX_GROUP_SEATS), 'too_long'),
    v.check(onlyCheckedKeys, 'seat_id'),
    v.record(seatId, value, 'type'),
  );
}

/** An item-line id. */
export const lineId = v.pipe(v.string('type'), v.regex(SHORT_ID, 'line_id'));

/** A whole number from min to max; every failure answers the one code given. The return type is valibot's own. */
export function wholeNumber(
  min: number,
  max: number,
  code: 'amount' | 'exponent' | 'schema_version',
) {
  return v.pipe(v.number('type'), v.integer(code), v.minValue(min, code), v.maxValue(max, code));
}

/** Minor units from 0 to the cap (spec 7.7). */
export const amount = wholeNumber(0, MAX_AMOUNT, 'amount');

/** Minor units from 1 to the cap. */
export const positiveAmount = wholeNumber(1, MAX_AMOUNT, 'amount');

/** Minor units either side of zero, within the cap. */
export const signedAmount = wholeNumber(-MAX_AMOUNT, MAX_AMOUNT, 'amount');

/**
 * The largest share weight, in thousandths: a million shares. Weights up to the largest safe
 * integer made the exact arithmetic of a bill of 200 people several times slower.
 */
const MAX_SHARE_WEIGHT = 1_000_000_000;

/** A share weight in thousandths (1500 is one and a half shares), from 0 to a million shares. */
export const shareWeight = wholeNumber(0, MAX_SHARE_WEIGHT, 'amount');

/** A count from 0 to the largest safe integer. */
export const count = wholeNumber(0, Number.MAX_SAFE_INTEGER, 'amount');

/** A Unix time in milliseconds (spec 7.1). */
export const timestamp = wholeNumber(0, Number.MAX_SAFE_INTEGER, 'amount');

/** 0 or 1. */
export const flag = v.picklist([0, 1], 'flag');

/** An ISO 4217 code from the pinned table (spec 7.7). */
export const currency = v.pipe(
  v.string('type'),
  v.check((code: string) => currencyExponent(code) !== null, 'currency'),
);

/** A currency exponent: 0 to 4 decimal places. */
export const exponent = wholeNumber(0, 4, 'exponent');

/**
 * A map keyed by currency code; a key valibot would skip answers currency, and more keys than the
 * table has codes answer too_long before any is read. The return type is valibot's own.
 */
export function currencyMap<const TValue extends v.GenericSchema>(value: TValue) {
  return v.pipe(
    v.custom<Record<string, unknown>>(isObject, 'type'),
    v.check(atMostKeys(CURRENCY_EXPONENTS.size), 'too_long'),
    v.check(onlyCheckedKeys, 'currency'),
    v.record(currency, value, 'type'),
  );
}

/** A category code from Pitchkin's table. */
export const category = v.pipe(v.string('type'), v.check(isCategory, 'category'));

/** Says whether text is a real calendar day written YYYY-MM-DD, years 0001 to 9999. */
export function isDay(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match === null) return false;
  const year = Number.parseInt(match[1] as string, 10);
  const month = Number.parseInt(match[2] as string, 10);
  const date = Number.parseInt(match[3] as string, 10);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return (
    year >= 1 && month >= 1 && month <= 12 && date >= 1 && date <= (lengths[month - 1] as number)
  );
}

/** A calendar day, YYYY-MM-DD (spec 7.1). */
export const day = v.pipe(v.string('type'), v.check(isDay, 'date'));

/** The longest decimal text: far more digits than any rate needs, and a bound on its size. */
const MAX_DECIMAL_LENGTH = 40;

/** A decimal rate such as "1.0835", at most 40 characters, kept as text so no float ever touches it (spec 7.3, fx_rates). */
export const decimalText = v.pipe(
  v.string('type'),
  v.maxLength(MAX_DECIMAL_LENGTH, 'decimal'),
  v.regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/, 'decimal'),
);

/**
 * Typed text: normalized (spec 7.11), never blank, at most limit graphemes and at most
 * BYTES_PER_GRAPHEME bytes for each of them. A raw text of more than twice as many UTF-16 units is
 * refused before it is normalized, so its size costs no CPU; a paste with stray spaces still fits. A
 * blank result answers name_invalid, the code of the Worker's 422. The return type is valibot's own.
 */
export function text(kind: TextKind, limit: number) {
  const most = limit * BYTES_PER_GRAPHEME[kind];
  return v.pipe(
    v.string('type'),
    v.check((raw: string) => raw.length <= 2 * most, 'too_long'),
    v.transform((input: string) => normalizeText(input, kind)),
    v.check((normalized: string) => !isBlank(normalized), 'name_invalid'),
    v.check(
      (normalized: string) => utf8Length(normalized) <= most && graphemeCount(normalized) <= limit,
      'too_long',
    ),
  );
}

/** Says whether every value in a list is different. */
export function allDifferent(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

/**
 * A rule about a whole object whose issue sits at one of its keys. It does what valibot's forward
 * does around a check, without forward's search through every earlier issue, which takes time that
 * grows with the square of a hostile list. The return type is valibot's own.
 */
export function checkAt<TInput extends Record<string, unknown>>(
  key: keyof TInput & string,
  holds: (input: TInput) => boolean,
  code: IssueCode,
) {
  return v.rawCheck<TInput>(({ dataset, addIssue }) => {
    if (!dataset.typed || holds(dataset.value)) return;
    const { value: input } = dataset;
    addIssue({
      message: code,
      path: [{ type: 'object', origin: 'value', input, key, value: input[key] }],
    });
  });
}

/** Any JSON object, its keys not yet checked: an op's state before its own schema runs. */
export const jsonObject = v.custom<Record<string, unknown>>(isObject, 'type');
