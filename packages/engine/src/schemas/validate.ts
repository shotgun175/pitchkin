import type * as v from 'valibot';
import { isTombstone, TOMBSTONE } from '../fold/history';
import { checkExpense } from '../splits/owed';
import { SHORT_ID, UUID } from './common';
import { ExpenseStateSchema, TombstoneSchema, type ExpenseState } from './expense';
import { parseWith, type Issue, type IssueCode, type Result } from './issues';
import { KIND_ENTITY, OpRecordSchema, type EntityKind, type OpKind, type OpRecord } from './op';
import { utf8Length } from '../text/normalize';
import {
  CommentStateSchema,
  DeviceJoinStateSchema,
  DeviceSignoutStateSchema,
  FilePurgeStateSchema,
  GroupStateSchema,
  LinkResetStateSchema,
  LinkSetStateSchema,
  RedactStateSchema,
  SeatStateSchema,
  type GroupState,
  type SeatState,
} from './states';

/**
 * The op kinds this engine version accepts end to end. Payments, item claims, recurrences and
 * bundles arrive with the parts of the app that use them; until then they answer
 * kind_not_supported.
 */
export const SUPPORTED_KINDS: ReadonlySet<OpKind> = new Set<OpKind>([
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
  'comment.add',
  'comment.delete',
  'undo',
  'version.restore',
  'device.join',
  'device.signout',
  'link.set',
  'link.reset',
  'redact',
  'file.purge',
]);

/** Entity kinds an undo or a version restore may target in this engine version. */
const RESTORABLE: ReadonlySet<EntityKind> = new Set<EntityKind>([
  'group',
  'seat',
  'expense',
  'comment',
]);

/** The schema of each event's state: an event's kind alone says what it holds. */
const EVENT_STATES: Partial<Readonly<Record<OpKind, v.GenericSchema>>> = {
  'device.join': DeviceJoinStateSchema,
  'device.signout': DeviceSignoutStateSchema,
  'link.set': LinkSetStateSchema,
  'link.reset': LinkResetStateSchema,
  redact: RedactStateSchema,
  'file.purge': FilePurgeStateSchema,
};

/**
 * The most bytes one state takes as JSON. The largest bill people make, 200 of them on 200 item lines
 * with 4 names each and a full note, takes 54,000; a page of ops holds several of the largest.
 */
export const MAX_STATE_BYTES = 65_536;

/** The fields of an op that its state is validated against. */
export type OpStateInput = Pick<OpRecord, 'kind' | 'entity_kind' | 'entity_id' | 'state'>;

/** A failed result with one issue. */
function refuse(path: string, code: IssueCode): Result<never> {
  return { ok: false, issues: [{ path, code }] };
}

/** Refuses a valid state that is too large to store; the size is that of the normalized value. */
function sized<T>(result: Result<T>): Result<T> {
  if (!result.ok || utf8Length(JSON.stringify(result.value)) <= MAX_STATE_BYTES) return result;
  return refuse('', 'too_large');
}

/** Validates a live state of one entity kind; a seat never merges into itself, and every kind reaching the end is an expense, which also passes the money recheck. */
function liveResult(entityKind: EntityKind, state: unknown, entityId: string): Result<unknown> {
  if (entityKind === 'group') return sized(parseWith(GroupStateSchema, state));
  if (entityKind === 'seat') {
    const seat = sized(parseWith(SeatStateSchema, state));
    return seat.ok && seat.value.into === entityId ? refuse('into', 'same_seat') : seat;
  }
  if (entityKind === 'comment') return sized(parseWith(CommentStateSchema, state));
  const parsed = sized(parseWith(ExpenseStateSchema, state));
  if (!parsed.ok) return parsed;
  const money = checkExpense(parsed.value as ExpenseState, entityId);
  return money.length === 0 ? parsed : { ok: false, issues: money };
}

/**
 * What a seat op's own kind demands of its state (spec 7.5), as far as the op alone shows it:
 * seat.add writes an active, unclaimed seat; seat.claim an active seat with its account;
 * seat.unclaim no account; seat.remove the status removed; seat.merge the status merged;
 * seat.forget no household label (spec 11.14). What needs the state before (a seat.set that keeps
 * acct, st and into, a claim on an unclaimed seat) is the Worker's to check.
 */
function seatMisfit(kind: OpKind, seat: SeatState): Issue | null {
  const at = (path: string): Issue => ({ path, code: 'invalid' });
  if (kind === 'seat.add')
    return seat.st !== 'active' ? at('st') : seat.acct !== undefined ? at('acct') : null;
  if (kind === 'seat.claim')
    return seat.acct === undefined ? at('acct') : seat.st !== 'active' ? at('st') : null;
  if (kind === 'seat.unclaim') return seat.acct !== undefined ? at('acct') : null;
  if (kind === 'seat.remove') return seat.st !== 'removed' ? at('st') : null;
  if (kind === 'seat.merge') return seat.st !== 'merged' ? at('st') : null;
  if (kind === 'seat.forget') return seat.hh !== undefined ? at('hh') : null;
  return null;
}

/**
 * Validates one op's state the way the phone does before sending and the Worker does before
 * writing (spec 7.11): the kind must be supported and match its entity kind; the entity id must
 * have its kind's shape; deletes write the tombstone, and only an undo of a bill or comment
 * create may write it otherwise; only group.delete, and an undo that puts a delete back, write a
 * group's del; a seat op's state must fit its kind; every other state must pass its schema, which
 * normalizes typed text, and an expense must pass the money recheck. Whatever the four fields
 * hold, it answers issues and never throws. Answers the state to store: store that value, never
 * the input, which may hold text not yet normalized.
 */
export function validateOpState(op: OpStateInput): Result<unknown> {
  if (!SUPPORTED_KINDS.has(op.kind)) return refuse('kind', 'kind_not_supported');
  const expected = KIND_ENTITY[op.kind];
  if (expected === null ? !RESTORABLE.has(op.entity_kind) : expected !== op.entity_kind)
    return refuse('entity_kind', 'entity_kind');
  const [shape, code]: [RegExp, IssueCode] =
    op.entity_kind === 'seat' ? [SHORT_ID, 'seat_id'] : [UUID, 'id'];
  if (typeof op.entity_id !== 'string' || !shape.test(op.entity_id))
    return refuse('entity_id', code);
  const event = EVENT_STATES[op.kind];
  if (event !== undefined) return parseWith(event, op.state);
  if (op.kind === 'expense.delete' || op.kind === 'comment.delete')
    return parseWith(TombstoneSchema, op.state);
  if (isTombstone(op.state)) {
    const undoesCreate =
      op.kind === 'undo' && (op.entity_kind === 'expense' || op.entity_kind === 'comment');
    return undoesCreate ? { ok: true, value: TOMBSTONE } : refuse('state', 'invalid');
  }
  const result = liveResult(op.entity_kind, op.state, op.entity_id);
  if (!result.ok || op.kind === 'undo') return result;
  if (op.entity_kind === 'seat') {
    const misfit = seatMisfit(op.kind, result.value as SeatState);
    return misfit === null ? result : { ok: false, issues: [misfit] };
  }
  if (op.entity_kind !== 'group') return result;
  const deleted = (result.value as GroupState).del === 1;
  return deleted === (op.kind === 'group.delete') ? result : refuse('del', 'invalid');
}

/** Validates an op's envelope as phones receive it (spec 7.3). */
export function parseOpRecord(input: unknown): Result<OpRecord> {
  return parseWith(OpRecordSchema, input);
}
