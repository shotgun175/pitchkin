import * as v from 'valibot';
import { MAX_AMOUNT } from '../money/amount';
import { currencyExponent } from '../money/currencies';
import { LIMITS } from '../text/normalize';
import { ENGINE_VERSIONS } from '../version';
import {
  allDifferent,
  amount,
  category,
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
  signedAmount,
  text,
  wholeNumber,
} from './common';

/** A non-empty list of different seats. */
const seatList = v.pipe(
  v.array(seatId, 'type'),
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
      {
        m: v.literal('exact'),
        in: v.pipe(v.record(seatId, amount, 'type'), v.check(hasSeats, 'empty')),
      },
      'type',
    ),
    v.strictObject(
      {
        m: v.literal('percent'),
        in: v.pipe(
          v.record(seatId, wholeNumber(0, 10_000, 'amount'), 'type'),
          v.check(hasSeats, 'empty'),
        ),
      },
      'type',
    ),
    v.strictObject(
      {
        m: v.literal('shares'),
        in: v.pipe(v.record(seatId, count, 'type'), v.check(hasSeats, 'empty')),
      },
      'type',
    ),
    v.strictObject(
      {
        m: v.literal('adjust'),
        in: v.strictObject(
          { seats: seatList, adj: v.record(seatId, signedAmount, 'type') },
          'type',
        ),
      },
      'type',
    ),
    v.strictObject({ m: v.literal('items'), in: v.null('type') }, 'type'),
    v.strictObject(
      {
        m: v.literal('net'),
        in: v.pipe(v.record(seatId, signedAmount, 'type'), v.check(hasSeats, 'empty')),
      },
      'type',
    ),
  ],
  'split_method',
);

/** A split, by method. */
export type Split = v.InferOutput<typeof SplitSchema>;

/** One item line of an itemized bill (spec 7.8): qty is thousandths and for display only. */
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
    claims: v.record(seatId, count, 'type'),
    scanRef: v.exactOptional(wholeNumber(0, 99, 'amount')),
  },
  'type',
);

/** One item line. */
export type ItemLine = v.InferOutput<typeof ItemLineSchema>;

/** An itemized bill's lines, each id once. */
const itemLines = v.pipe(
  v.array(ItemLineSchema, 'type'),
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
 * payer, each seat once; item lines appear exactly when the method is items.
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
      pay: v.array(PayerSchema, 'type'),
      split: SplitSchema,
      owed: v.record(seatId, owedAmount, 'type'),
      items: v.exactOptional(v.strictObject({ lines: itemLines, claimOpen: flag }, 'type')),
      files: v.exactOptional(
        v.pipe(
          v.array(entityId, 'type'),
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
  v.forward(
    v.check((s) => currencyExponent(s.cur) === s.exp, 'exponent'),
    ['exp'],
  ),
  v.forward(
    v.check((s) => (s.split.m === 'net' ? s.tot !== 0 : s.tot >= 1), 'total'),
    ['tot'],
  ),
  v.forward(
    v.check((s) => (s.split.m === 'net' ? s.pay.length === 0 : s.pay.length >= 1), 'invalid'),
    ['pay'],
  ),
  v.forward(
    v.check((s) => allDifferent(s.pay.map((payer) => payer.s)), 'duplicate'),
    ['pay'],
  ),
  v.forward(
    v.check((s) => s.split.m !== 'net' || Object.keys(s.owed).length === 0, 'invalid'),
    ['owed'],
  ),
  v.forward(
    v.check((s) => s.split.m !== 'net' || s.ref === 0, 'invalid'),
    ['ref'],
  ),
  v.forward(
    v.check((s) => (s.split.m === 'items') === (s.items !== undefined), 'invalid'),
    ['items'],
  ),
);

/** An expense's state. */
export type ExpenseState = v.InferOutput<typeof ExpenseStateSchema>;

/** The state a delete writes: {del: 1} and nothing else (spec 7.6). */
export const TombstoneSchema = v.strictObject({ del: v.literal(1, 'flag') }, 'type');
