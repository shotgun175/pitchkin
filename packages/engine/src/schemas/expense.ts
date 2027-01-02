import * as v from 'valibot';
import { MAX_AMOUNT } from '../money/amount';
import { currencyExponent } from '../money/currencies';
import { LIMITS, MAX_GROUP_SEATS } from '../text/normalize';
import { ENGINE_VERSIONS } from '../version';
import {
  allDifferent,
  amount,
  cappedList,
  category,
  checkAt,
  count,
  currency,
  day,
  decimalText,
  entityId,
  exponent,
  flag,
  lineId,
  positiveAmount,
  seatId,
  seatMap,
  shareWeight,
  signedAmount,
  text,
  wholeNumber,
} from './common';

/** At most this many item lines on one bill: twice what one scan can bring (MAX_SCANNED_LINES). */
export const MAX_ITEM_LINES = 200;

/** At most this many files on one bill: one receipt today, with room for more later. */
export const MAX_BILL_FILES = 10;

/** A non-empty list of different seats, at most as many as a group may have. */
const seatList = v.pipe(
  cappedList(seatId, MAX_GROUP_SEATS),
  v.minLength(1, 'empty'),
  v.check((seats: string[]) => allDifferent(seats), 'duplicate'),
);

/** Says whether a seat map lists at least one seat. */
function hasSeats(map: Record<string, number>): boolean {
  return Object.keys(map).length > 0;
}

/**
 * The split of spec 7.8, one variant per method. The shapes are piece 1's data model; the engine
 * skeleton computes equal and shares, and piece 2 adds the other methods' arithmetic and sums.
 */
export const SplitSchema = v.variant(
  'm',
  [
    v.strictObject(
      { m: v.literal('equal'), in: v.strictObject({ seats: seatList }, 'type') },
      'type',
    ),
    v.strictObject(
      { m: v.literal('exact'), in: v.pipe(seatMap(amount), v.check(hasSeats, 'empty')) },
      'type',
    ),
    v.strictObject(
      {
        m: v.literal('percent'),
        in: v.pipe(seatMap(wholeNumber(0, 10_000, 'amount')), v.check(hasSeats, 'empty')),
      },
      'type',
    ),
    v.strictObject(
      { m: v.literal('shares'), in: v.pipe(seatMap(shareWeight), v.check(hasSeats, 'empty')) },
      'type',
    ),
    v.strictObject(
      {
        m: v.literal('adjust'),
        in: v.strictObject({ seats: seatList, adj: seatMap(signedAmount) }, 'type'),
      },
      'type',
    ),
    v.strictObject({ m: v.literal('items'), in: v.null('type') }, 'type'),
    v.strictObject(
      { m: v.literal('net'), in: v.pipe(seatMap(signedAmount), v.check(hasSeats, 'empty')) },
      'type',
    ),
  ],
  'split_method',
);

/** A split, by method. */
export type Split = v.InferOutput<typeof SplitSchema>;

/** One item line of an itemized bill (spec 7.8): qty is thousandths and for display only; a claim is a share weight. */
export const ItemLineSchema = v.strictObject(
  {
    id: lineId,
    name: text('line', LIMITS.item),
    a: signedAmount,
    qty: count,
    kind: v.picklist(['item', 'tax', 'tip', 'fee', 'discount', 'rounding'], 'enum'),
    alloc: v.picklist(['claims', 'prop', 'equal', 'item'], 'enum'),
    base: v.exactOptional(v.picklist(['items', 'items_tax'], 'enum')),
    target: v.exactOptional(lineId),
    taxable: flag,
    claims: seatMap(shareWeight),
    scanRef: v.exactOptional(wholeNumber(0, 99, 'amount')),
  },
  'type',
);

/** One item line. */
export type ItemLine = v.InferOutput<typeof ItemLineSchema>;

/** An itemized bill's lines, each id once, at most MAX_ITEM_LINES. */
const itemLines = v.pipe(
  cappedList(ItemLineSchema, MAX_ITEM_LINES),
  v.minLength(1, 'empty'),
  v.check((lines: ItemLine[]) => allDifferent(lines.map((line) => line.id)), 'duplicate'),
);

/** An owed amount: never below zero, and the issue's path names the seat (spec 7.8, R11). */
const owedAmount = v.pipe(
  v.number('type'),
  v.integer('amount'),
  v.minValue(0, 'owed_negative'),
  v.maxValue(MAX_AMOUNT, 'amount'),
);

/** A payer and the amount paid. */
const PayerSchema = v.strictObject({ s: seatId, a: positiveAmount }, 'type');

/** The record a currency conversion leaves on a bill (spec 7.9, R16). */
const FxSchema = v.strictObject(
  {
    cur0: currency,
    tot0: signedAmount,
    split0: SplitSchema,
    rate: decimalText,
    day,
    items0: v.exactOptional(itemLines),
  },
  'type',
);

/**
 * An expense's state (spec 7.6), with the cross-field rules every method shares: exp is the
 * table's exponent for cur; tot is above 0, except an imported net row, which is signed and not 0;
 * a net row has no payers, no owed amounts and no refund, while every other bill has at least one
 * payer, each seat once and at most the seats a group may have; item lines appear exactly when the method is items.
 */
export const ExpenseStateSchema = v.pipe(
  v.strictObject(
    {
      d: text('line', LIMITS.description),
      notes: v.exactOptional(text('multiline', LIMITS.note)),
      date: day,
      cat: category,
      cur: currency,
      exp: exponent,
      tot: signedAmount,
      ref: flag,
      pay: cappedList(PayerSchema, MAX_GROUP_SEATS),
      split: SplitSchema,
      owed: seatMap(owedAmount),
      items: v.exactOptional(v.strictObject({ lines: itemLines, claimOpen: flag }, 'type')),
      files: v.exactOptional(
        v.pipe(
          cappedList(entityId, MAX_BILL_FILES),
          v.check((ids: string[]) => allDifferent(ids), 'duplicate'),
        ),
      ),
      rec: v.exactOptional(
        v.strictObject(
          { id: entityId, n: wholeNumber(1, Number.MAX_SAFE_INTEGER, 'amount') },
          'type',
        ),
      ),
      bundle: v.exactOptional(entityId),
      fx: v.exactOptional(FxSchema),
      eng: v.picklist(ENGINE_VERSIONS, 'engine_version'),
    },
    'type',
  ),
  checkAt('exp', (s) => currencyExponent(s.cur) === s.exp, 'exponent'),
  checkAt('tot', (s) => (s.split.m === 'net' ? s.tot !== 0 : s.tot >= 1), 'total'),
  checkAt('pay', (s) => (s.split.m === 'net' ? s.pay.length === 0 : s.pay.length >= 1), 'invalid'),
  checkAt('pay', (s) => allDifferent(s.pay.map((payer) => payer.s)), 'duplicate'),
  checkAt('owed', (s) => s.split.m !== 'net' || Object.keys(s.owed).length === 0, 'invalid'),
  checkAt('ref', (s) => s.split.m !== 'net' || s.ref === 0, 'invalid'),
  checkAt('items', (s) => (s.split.m === 'items') === (s.items !== undefined), 'invalid'),
);

/** An expense's state. */
export type ExpenseState = v.InferOutput<typeof ExpenseStateSchema>;

/** The state a delete writes: {del: 1} and nothing else (spec 7.6). */
export const TombstoneSchema = v.strictObject({ del: v.literal(1, 'flag') }, 'type');
