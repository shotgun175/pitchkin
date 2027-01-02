import { EngineError } from '../errors';
import type { OpKind, OpRecord } from '../schemas/op';
import type { RedactState } from '../schemas/states';

/** The state a delete writes, and an undo of a create (spec 7.6, 7.10). */
export const TOMBSTONE: Readonly<{ del: 1 }> = Object.freeze({ del: 1 });

/** Says whether a state is the tombstone {del: 1} and nothing else. */
export function isTombstone(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    Object.keys(state).length === 1 &&
    (state as { del?: unknown }).del === 1
  );
}

/** Op kinds no one can undo: events, claims and unclaims (spec 18.1 rule 5), and forgetting (spec 7.10). */
const FINAL_KINDS: ReadonlySet<OpKind> = new Set<OpKind>([
  'device.join',
  'device.signout',
  'link.set',
  'link.reset',
  'redact',
  'file.purge',
  'seat.claim',
  'seat.unclaim',
  'seat.forget',
]);

/** Says whether an op kind may be undone at all; the Worker also checks that the op is still the head (spec 7.10). */
export function isUndoable(kind: OpKind): boolean {
  return !FINAL_KINDS.has(kind);
}

/** What undoState reads of the op it undoes. */
type UndoTarget = Pick<OpRecord, 'kind' | 'entity_kind' | 'entity_id' | 'prev_seq'>;

/** What undoState reads of the op at the target's prev_seq. */
type UndoBefore = Pick<OpRecord, 'seq' | 'entity_id' | 'state'>;

/**
 * The state an undo of target writes (spec 7.10): the entity's state before target, or the
 * tombstone when target created a bill, payment or comment. before is the op at target.prev_seq.
 * Undoing a group's or a seat's create, or a final kind, breaks the contract.
 */
export function undoState(target: UndoTarget, before: UndoBefore | null): unknown {
  if (!isUndoable(target.kind)) throw new EngineError('not_undoable');
  if (target.prev_seq === null) {
    if (target.entity_kind === 'group' || target.entity_kind === 'seat')
      throw new EngineError('not_undoable');
    return TOMBSTONE;
  }
  if (before === null || before.seq !== target.prev_seq || before.entity_id !== target.entity_id) {
    throw new EngineError('undo_chain');
  }
  return before.state;
}

/**
 * Applies a redaction to one state (spec 7.10, T3): the listed text fields the state has are
 * replaced and the listed keys removed. Amounts are never touched: the redact schema can set only
 * name, d, notes and text, and remove only acct and hh.
 */
export function applyRedaction(state: unknown, redaction: RedactState): unknown {
  const next: Record<string, unknown> = { ...(state as Record<string, unknown>) };
  for (const [key, value] of Object.entries(redaction.set ?? {})) {
    if (key in next) next[key] = value;
  }
  for (const key of redaction.unset ?? []) delete next[key];
  return next;
}

/**
 * Applies a redaction to an op's patch. A removed key that is there stays with the value null, which
 * already means "removed" in a patch, because the patch also says which fields the op touched. A
 * field the op removed stays removed.
 */
function redactPatch(patch: Record<string, unknown>, redaction: RedactState): typeof patch {
  const next = { ...patch };
  for (const [key, value] of Object.entries(redaction.set ?? {})) {
    if (key in next && next[key] !== null) next[key] = value;
  }
  for (const key of redaction.unset ?? []) if (key in next) next[key] = null;
  return next;
}

/**
 * Applies a redaction to a whole op, state and patch, because a rename keeps the name in both. An op
 * the redaction does not list comes back as it is.
 */
export function redactOp(op: OpRecord, redaction: RedactState): OpRecord {
  const listed =
    redaction.e === op.entity_id &&
    redaction.ek === op.entity_kind &&
    redaction.seqs.includes(op.seq);
  if (!listed) return op;
  return {
    ...op,
    state: applyRedaction(op.state, redaction) as Record<string, unknown>,
    patch: op.patch === null ? null : redactPatch(op.patch, redaction),
  };
}
