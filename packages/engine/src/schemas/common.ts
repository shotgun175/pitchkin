import * as v from 'valibot';
import { isObject } from '../json';
import { MAX_AMOUNT } from '../money/amount';
import { currencyExponent } from '../money/currencies';
import { graphemeCount, normalizeText, type TextKind } from '../text/normalize';
import { isCategory } from './categories';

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

/** A count or weight from 0 to the largest safe integer. */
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

/** A decimal rate such as "1.0835", kept as text so no float ever touches it (spec 7.3, fx_rates). */
export const decimalText = v.pipe(
  v.string('type'),
  v.regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/, 'decimal'),
);

/**
 * Typed text: normalized (spec 7.11), never empty, at most limit graphemes. An empty result
 * answers name_invalid, the code of the Worker's 422. The return type is valibot's own.
 */
export function text(kind: TextKind, limit: number) {
  return v.pipe(
    v.string('type'),
    v.transform((input: string) => normalizeText(input, kind)),
    v.check((normalized: string) => normalized !== '', 'name_invalid'),
    v.check((normalized: string) => graphemeCount(normalized) <= limit, 'too_long'),
  );
}

/** Says whether every value in a list is different. */
export function allDifferent(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

/** Any JSON object, its keys not yet checked: an op's state before its own schema runs. */
export const jsonObject = v.custom<Record<string, unknown>>(isObject, 'type');
