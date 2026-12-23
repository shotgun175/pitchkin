import * as v from 'valibot';
import { currencyExponent } from '../money/currencies';
import { LIMITS } from '../text/normalize';
import { ENGINE_VERSIONS } from '../version';
import {
  allDifferent,
  count,
  currency,
  day,
  entityId,
  exponent,
  flag,
  positiveAmount,
  seatId,
  seatMap,
  SHORT_ID,
  text,
  UUID,
  wholeNumber,
} from './common';

/**
 * A payment's state (spec 7.6): any amount from one seat to another in one currency. The shape
 * is piece 1's data model; payments are accepted from piece 2, which brings squaring up.
 */
export const PaymentStateSchema = v.pipe(
  v.strictObject(
    {
      from: seatId,
      to: seatId,
      a: positiveAmount,
      cur: currency,
      exp: exponent,
      date: day,
      notes: v.exactOptional(text('multiline', LIMITS.note)),
      meth: v.picklist(['cash', 'other'], 'enum'),
      auto: flag,
      bundle: v.exactOptional(entityId),
      eng: v.picklist(ENGINE_VERSIONS, 'engine_version'),
    },
    'type',
  ),
  v.forward(
    v.check((s) => currencyExponent(s.cur) === s.exp, 'exponent'),
    ['exp'],
  ),
  v.forward(
    v.check((s) => s.from !== s.to, 'same_seat'),
    ['to'],
  ),
);

/** A payment's state. */
export type PaymentState = v.InferOutput<typeof PaymentStateSchema>;

/** Says whether a default split's weights fit its method (spec 7.8): percent adds up to 10,000 basis points, and shares has a weight above zero. An equal split needs neither. */
function defaultSplitFits(split: {
  m: 'equal' | 'percent' | 'shares';
  w: Record<string, number>;
}): boolean {
  if (split.m === 'equal') return true;
  let sum = 0n;
  for (const weight of Object.values(split.w)) sum += BigInt(weight);
  return split.m === 'percent' ? sum === 10_000n : sum > 0n;
}

/**
 * A group's state (spec 7.6). A default split is a proportion: equal, percent (basis points) or
 * shares (thousandths), its weights per seat; a percent split adds up to 10,000, and a shares split
 * has at least one weight above zero. group.delete writes the same settings with del 1,
 * plus why when the dormant sweep put the group away (P9), so group.restore writes them back
 * without either (plan 1c settles spec 18.5's question of where the reason lives).
 */
export const GroupStateSchema = v.pipe(
  v.strictObject(
    {
      name: text('line', LIMITS.groupName),
      t: v.picklist(['home', 'trip', 'couple', 'other'], 'enum'),
      cur: currency,
      simp: flag,
      defSplit: v.exactOptional(
        v.strictObject(
          { m: v.picklist(['equal', 'percent', 'shares'], 'split_method'), w: seatMap(count) },
          'type',
        ),
      ),
      av: v.exactOptional(entityId),
      cov: v.exactOptional(entityId),
      del: v.exactOptional(v.literal(1, 'flag')),
      why: v.exactOptional(v.picklist(['dormant', 'dormant_nolink'], 'enum')),
    },
    'type',
  ),
  v.forward(
    v.check((s) => s.why === undefined || s.del === 1, 'invalid'),
    ['why'],
  ),
  v.forward(
    v.check((s) => s.defSplit === undefined || defaultSplitFits(s.defSplit), 'invalid'),
    ['defSplit'],
  ),
);

/** A group's state. */
export type GroupState = v.InferOutput<typeof GroupStateSchema>;

/** A seat's state (spec 7.6): name, household, claiming account, status and, when merged, the kept seat (R6). */
export const SeatStateSchema = v.pipe(
  v.strictObject(
    {
      name: text('line', LIMITS.seatName),
      hh: v.exactOptional(text('line', LIMITS.household)),
      acct: v.exactOptional(entityId),
      st: v.picklist(['active', 'removed', 'merged'], 'enum'),
      into: v.exactOptional(seatId),
    },
    'type',
  ),
  v.forward(
    v.check((s) => (s.st === 'merged') === (s.into !== undefined), 'invalid'),
    ['into'],
  ),
);

/** A seat's state. */
export type SeatState = v.InferOutput<typeof SeatStateSchema>;

/**
 * A comment's state (plan 1c settles spec 18.5's keys): on, the expense it belongs to, which the
 * Worker copies into entities.parent_id, and its text.
 */
export const CommentStateSchema = v.strictObject(
  { on: entityId, text: text('multiline', LIMITS.comment) },
  'type',
);

/** A comment's state. */
export type CommentState = v.InferOutput<typeof CommentStateSchema>;

/** The text fields a redaction may set, and the keys it may remove, for each entity kind (spec 7.10, 11.14). */
const REDACTABLE: Readonly<
  Record<
    'seat' | 'expense' | 'payment' | 'comment',
    { readonly set: readonly string[]; readonly unset: readonly string[] }
  >
> = {
  seat: { set: ['name'], unset: ['acct', 'hh'] },
  expense: { set: ['d', 'notes'], unset: [] },
  payment: { set: ['notes'], unset: [] },
  comment: { set: ['text'], unset: [] },
};

/**
 * A redact event's state (spec 7.10, T3; plan 1c settles its shape): the entity and its kind, the
 * seqs of the ops it rewrote, and the rewrite itself, so phones patch their copies the same way.
 * Only text can be set (a seat's name, a bill's d and notes, a payment's notes, a comment's text)
 * and only a seat's acct and hh removed (the household label goes with "Forget this person",
 * spec 11.14), never an amount. It must rewrite something.
 */
export const RedactStateSchema = v.pipe(
  v.strictObject(
    {
      e: v.string('type'),
      ek: v.picklist(['seat', 'expense', 'payment', 'comment'], 'entity_kind'),
      seqs: v.pipe(
        v.array(wholeNumber(1, Number.MAX_SAFE_INTEGER, 'amount'), 'type'),
        v.minLength(1, 'empty'),
        v.check((seqs: number[]) => allDifferent(seqs), 'duplicate'),
      ),
      set: v.exactOptional(
        v.strictObject(
          {
            name: v.exactOptional(text('line', LIMITS.seatName)),
            d: v.exactOptional(text('line', LIMITS.description)),
            notes: v.exactOptional(text('multiline', LIMITS.note)),
            text: v.exactOptional(text('multiline', LIMITS.comment)),
          },
          'type',
        ),
      ),
      unset: v.exactOptional(
        v.pipe(
          v.array(v.picklist(['acct', 'hh'], 'enum'), 'type'),
          v.minLength(1, 'empty'),
          v.check((keys: ('acct' | 'hh')[]) => allDifferent(keys), 'duplicate'),
        ),
      ),
    },
    'type',
  ),
  v.forward(
    v.check((s) => (s.ek === 'seat' ? SHORT_ID.test(s.e) : UUID.test(s.e)), 'id'),
    ['e'],
  ),
  v.forward(
    v.check((s) => Object.keys(s.set ?? {}).length > 0 || s.unset !== undefined, 'redaction'),
    ['set'],
  ),
  v.forward(
    v.check(
      (s) => Object.keys(s.set ?? {}).every((key) => REDACTABLE[s.ek].set.includes(key)),
      'redaction',
    ),
    ['set'],
  ),
  v.forward(
    v.check(
      (s) => (s.unset ?? []).every((key) => REDACTABLE[s.ek].unset.includes(key)),
      'redaction',
    ),
    ['unset'],
  ),
);

/** A redact event's state. */
export type RedactState = v.InferOutput<typeof RedactStateSchema>;

/** A file.purge event's state (spec 7.5, P2): the file whose bytes are gone. */
export const FilePurgeStateSchema = v.strictObject({ id: entityId }, 'type');

/** A file.purge event's state. */
export type FilePurgeState = v.InferOutput<typeof FilePurgeStateSchema>;
