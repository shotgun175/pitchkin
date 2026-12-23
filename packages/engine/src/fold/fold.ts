import { EngineError } from '../errors';
import type { ExpenseState } from '../schemas/expense';
import type { EntityKind, OpRecord } from '../schemas/op';
import type { FilePurgeState, PaymentState, RedactState } from '../schemas/states';
import { upcast } from '../upcast';
import { addUnits, deltaOf, expenseEffect, paymentEffect, type Effect } from './effects';
import { applyRedaction, isTombstone } from './history';

/** One entity's head as the fold sees it: its latest applied op. */
export type Head = {
  readonly kind: EntityKind;
  readonly rev: number;
  readonly lastSeq: number;
  state: unknown;
  readonly deleted: boolean;
  /**
   * The money effect of the state. For a deleted head it is what this fold last saw while the entity
   * was live, and null when the delete arrived first, so it depends on the order the ops came in:
   * balances never read it, and nothing may compare it.
   */
  readonly effect: Effect | null;
};

/** A group folded from its ops (spec 7.11): heads, exact sums, purged files and the redactions seen. */
export type GroupFold = {
  readonly groupId: string;
  headSeq: number;
  group: Head | null;
  readonly seats: Map<string, Head>;
  readonly entities: Map<string, Head>;
  /**
   * The exact sum of every live effect, by currency and then seat, zeros included. BigInt, because
   * heads arrive in an order phones can choose, and a sum part way may pass the safe integers
   * although no real balance does. Read them with balancesOf.
   */
  readonly sums: Map<string, Map<string, bigint>>;
  readonly purgedFiles: Set<string>;
  /**
   * Every redact event applied so far, by its seq. A copy of a listed op that arrives after the
   * event (an older page, a cached row) is rewritten as it is applied, so redacted text never
   * comes back (spec 8.12, T3). Whoever stores a fold stores these with it.
   */
  readonly redactions: Map<number, RedactState>;
};

/** A fold with nothing applied yet. */
export function emptyFold(groupId: string): GroupFold {
  return {
    groupId,
    headSeq: 0,
    group: null,
    seats: new Map(),
    entities: new Map(),
    sums: new Map(),
    purgedFiles: new Set(),
    redactions: new Map(),
  };
}

/** The money effect of a live state of one entity kind: expenses and payments only. */
export function effectOf(kind: EntityKind, state: unknown): Effect | null {
  if (kind === 'expense') return expenseEffect(state as ExpenseState);
  if (kind === 'payment') return paymentEffect(state as PaymentState);
  return null;
}

/** The fields of an op that say which redactions list it. */
export type OpKey = Pick<OpRecord, 'entity_kind' | 'entity_id' | 'seq'>;

/**
 * The redactions seen so far that list one op, oldest event first. A phone that stores an op row
 * rewrites it with each of these first, so a copy made before a redaction and delivered after the
 * redact event never brings the text back (spec 8.12, T3).
 */
export function redactionsOf(fold: GroupFold, op: OpKey): RedactState[] {
  return [...fold.redactions.keys()]
    .sort((a, b) => a - b)
    .map((seq) => fold.redactions.get(seq) as RedactState)
    .filter(
      (redaction) =>
        redaction.ek === op.entity_kind &&
        redaction.e === op.entity_id &&
        redaction.seqs.includes(op.seq),
    );
}

/** A state after every redaction seen that lists its op, oldest first, so the result is the same whatever order the events and the op arrived in. */
function redacted(fold: GroupFold, op: OpKey, state: unknown): unknown {
  return redactionsOf(fold, op).reduce(applyRedaction, state);
}

/** Builds the head an op leaves behind, rewritten by the redactions that list it. */
function headOf(fold: GroupFold, op: OpRecord, deleted: boolean, effect: Effect | null): Head {
  return {
    kind: op.entity_kind,
    rev: op.rev,
    lastSeq: op.seq,
    state: redacted(fold, op, op.state),
    deleted,
    effect,
  };
}

/** Applies a redact or file.purge event by what it lists; the other events change no folded state. */
function applyEvent(fold: GroupFold, op: OpRecord): void {
  if (op.kind === 'file.purge') {
    fold.purgedFiles.add((op.state as FilePurgeState).id);
    return;
  }
  if (op.kind !== 'redact') return;
  const redaction = op.state as RedactState;
  fold.redactions.set(op.seq, redaction);
  const head = (redaction.ek === 'seat' ? fold.seats : fold.entities).get(redaction.e);
  if (head === undefined) return;
  head.state = redacted(
    fold,
    { entity_kind: head.kind, entity_id: redaction.e, seq: head.lastSeq },
    head.state,
  );
}

/** Adds a balance change to the exact sums, which hold any size. */
function addToSums(sums: GroupFold['sums'], delta: Effect): void {
  for (const [cur, seats] of Object.entries(delta)) {
    const row = sums.get(cur) ?? new Map<string, bigint>();
    for (const [seat, n] of Object.entries(seats)) row.set(seat, (row.get(seat) ?? 0n) + BigInt(n));
    sums.set(cur, row);
  }
}

/**
 * The balances of a fold, {currency: {seat: minor}} with zeros dropped (spec 7.9). The same ops
 * give the same balances in whatever order they were applied. Throws overflow when a balance is
 * not a safe integer; the ops stay folded, so a later op can bring it back.
 */
export function balancesOf(fold: GroupFold): Effect {
  const balances: Effect = {};
  for (const [cur, seats] of fold.sums) {
    for (const [seat, sum] of seats) {
      const units = Number(sum);
      if (!Number.isSafeInteger(units)) throw new EngineError('overflow');
      addUnits(balances, cur, seat, units);
    }
  }
  return balances;
}

/**
 * Applies one op to a fold in place and returns the balance change it caused (spec 7.11, T3).
 * An entity op whose seq is not above the entity's last applied seq changes nothing, so
 * overlapping bootstrap and pull pages are harmless; redact and file.purge events apply by the
 * seqs and ids they list, whatever the head, and a redaction also reaches listed ops that arrive
 * after it. The op is upcast first, so an op newer than this engine is refused (schema_too_new).
 * A refused op (another group, a newer schema) leaves the fold exactly as it was. No op is refused
 * for the sum it leads to, because that would depend on the order the ops arrive in.
 */
export function applyOp(fold: GroupFold, record: OpRecord): Effect {
  if (record.group_id !== fold.groupId) throw new EngineError('wrong_group');
  const op = upcast(record);
  let delta: Effect = {};
  if (op.entity_kind === 'event') {
    applyEvent(fold, op);
  } else if (op.entity_kind === 'group') {
    if (fold.group === null || op.seq > fold.group.lastSeq)
      fold.group = headOf(fold, op, op.state['del'] === 1, null);
  } else {
    const map = op.entity_kind === 'seat' ? fold.seats : fold.entities;
    const before = map.get(op.entity_id) ?? null;
    if (before === null || op.seq > before.lastSeq) {
      const deleted = op.entity_kind !== 'seat' && isTombstone(op.state);
      const effect = deleted ? (before?.effect ?? null) : effectOf(op.entity_kind, op.state);
      delta = deltaOf(
        before === null || before.deleted ? null : before.effect,
        deleted ? null : effect,
      );
      addToSums(fold.sums, delta);
      map.set(op.entity_id, headOf(fold, op, deleted, effect));
    }
  }
  if (op.seq > fold.headSeq) fold.headSeq = op.seq;
  return delta;
}

/** Folds a group's ops, in the order given, into a new fold. */
export function foldOps(groupId: string, ops: Iterable<OpRecord>): GroupFold {
  const fold = emptyFold(groupId);
  for (const op of ops) applyOp(fold, op);
  return fold;
}
