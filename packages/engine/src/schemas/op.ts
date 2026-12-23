import * as v from 'valibot';
import {
  currencyMap,
  DEVICE_ALIAS,
  entityId,
  jsonObject,
  seatId,
  seatMap,
  SHORT_ID,
  timestamp,
  UUID,
  wholeNumber,
} from './common';

/** Every op kind of spec 7.5. */
export const OP_KINDS = [
  'group.create',
  'group.set',
  'group.delete',
  'group.restore',
  'seat.add',
  'seat.set',
  'seat.claim',
  'seat.unclaim',
  'seat.remove',
  'seat.merge',
  'seat.forget',
  'expense.put',
  'expense.delete',
  'items.claim',
  'payment.put',
  'payment.delete',
  'comment.add',
  'comment.delete',
  'recurrence.put',
  'recurrence.stop',
  'bundle.start',
  'bundle.step',
  'bundle.finish',
  'undo',
  'version.restore',
  'device.join',
  'device.signout',
  'link.set',
  'link.reset',
  'redact',
  'file.purge',
] as const;

/** An op kind. */
export type OpKind = (typeof OP_KINDS)[number];

/** The entity kinds of ops.entity_kind (spec 7.3). */
export const ENTITY_KINDS = [
  'group',
  'seat',
  'expense',
  'payment',
  'comment',
  'recurrence',
  'bundle',
  'event',
] as const;

/** An entity kind. */
export type EntityKind = (typeof ENTITY_KINDS)[number];

/** Who acted, as ops.actor_kind records it (spec 7.3). */
export const ACTOR_KINDS = ['account', 'guest', 'system', 'import'] as const;

/** The entity kind each op kind touches; undo and version.restore take their target's kind (null here). */
export const KIND_ENTITY: Readonly<Record<OpKind, EntityKind | null>> = {
  'group.create': 'group',
  'group.set': 'group',
  'group.delete': 'group',
  'group.restore': 'group',
  'seat.add': 'seat',
  'seat.set': 'seat',
  'seat.claim': 'seat',
  'seat.unclaim': 'seat',
  'seat.remove': 'seat',
  'seat.merge': 'seat',
  'seat.forget': 'seat',
  'expense.put': 'expense',
  'expense.delete': 'expense',
  'items.claim': 'expense',
  'payment.put': 'payment',
  'payment.delete': 'payment',
  'comment.add': 'comment',
  'comment.delete': 'comment',
  'recurrence.put': 'recurrence',
  'recurrence.stop': 'recurrence',
  'bundle.start': 'bundle',
  'bundle.step': 'bundle',
  'bundle.finish': 'bundle',
  undo: null,
  'version.restore': null,
  'device.join': 'event',
  'device.signout': 'event',
  'link.set': 'event',
  'link.reset': 'event',
  redact: 'event',
  'file.purge': 'event',
};

/** A seq: 1 or more. */
const seq = wholeNumber(1, Number.MAX_SAFE_INTEGER, 'amount');

/** A balance change, {currency: {seat: minor}} (spec 7.9). */
const deltaSchema = currencyMap(
  seatMap(wholeNumber(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 'amount')),
);

/**
 * One op as phones receive it: the ops row of spec 7.3 with state, patch and delta as parsed
 * JSON. This checks the envelope; validateOpState in validate.ts checks the state.
 */
export const OpRecordSchema = v.strictObject(
  {
    group_id: entityId,
    seq,
    op_id: entityId,
    bundle_id: v.nullable(entityId),
    kind: v.picklist(OP_KINDS, 'kind'),
    entity_kind: v.picklist(ENTITY_KINDS, 'entity_kind'),
    entity_id: v.pipe(
      v.string('type'),
      v.check((id: string) => UUID.test(id) || SHORT_ID.test(id), 'id'),
    ),
    rev: wholeNumber(0, Number.MAX_SAFE_INTEGER, 'amount'),
    prev_seq: v.nullable(seq),
    undoes_seq: v.nullable(seq),
    actor_seat_id: v.nullable(seatId),
    actor_kind: v.picklist(ACTOR_KINDS, 'enum'),
    device_id: v.nullable(v.pipe(v.string('type'), v.regex(DEVICE_ALIAS, 'device_id'))),
    state: jsonObject,
    patch: v.nullable(jsonObject),
    delta: v.nullable(deltaSchema),
    client_at: v.nullable(timestamp),
    created_at: timestamp,
    schema_v: wholeNumber(1, Number.MAX_SAFE_INTEGER, 'schema_version'),
    redacted_at: v.nullable(timestamp),
  },
  'type',
);

/** One op as phones receive it. */
export type OpRecord = v.InferOutput<typeof OpRecordSchema>;
