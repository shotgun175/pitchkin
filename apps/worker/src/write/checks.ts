import {
  validateOpState,
  type CommentState,
  type EntityKind,
  type ExpenseState,
  type GroupState,
  type OpKind,
  type OpRecord,
} from '@pitchkin/engine';
import { invalid, rejected, type Answer } from './answers';
import { seatsIn } from './seats-in';
import { stateFit } from './state-fit';
import type { Change, GroupWork, Working } from './working';

/** A state to check: the op it is for, and the state it takes the place of, null for a first one. */
type Draft = {
  kind: OpKind;
  entityKind: EntityKind;
  entityId: string;
  state: unknown;
  before: unknown;
};

/** A state as it will be stored, or why not. */
export type Checked = { ok: true; state: unknown } | { ok: false; answer: Answer };

/** Checks a state by itself and against the one before. What it gives is what may be stored. */
export function checkState({ kind, entityKind, entityId, state, before }: Draft): Checked {
  const fields = { kind, entity_kind: entityKind, entity_id: entityId };
  const valid = validateOpState({ ...fields, state: state as OpRecord['state'] });
  if (!valid.ok) return { ok: false, answer: invalid(valid.issues) };
  const misfits = stateFit({ ...fields, state: valid.value as OpRecord['state'] }, before);
  if (misfits.length > 0) return { ok: false, answer: invalid(misfits) };
  return { ok: true, state: valid.value };
}

/** The files a state names, by any of its fields. */
function filesIn(state: unknown): string[] {
  const { files = [], av, cov } = (state ?? {}) as Partial<ExpenseState & GroupState>;
  return [...files, av, cov].filter((file) => file !== undefined);
}

/** Says whether a default split is as it was, so that the names in it may be of people who left. */
function sameSplit(state: unknown, before: unknown): boolean {
  const [now, old] = [state, before ?? {}] as Partial<GroupState>[];
  return JSON.stringify(now?.defSplit) === JSON.stringify(old?.defSplit);
}

/** Checks what a state points to: active names, a live bill, and no file it did not have before. */
export function checkReferences(
  work: Working,
  { g, seats }: GroupWork,
  entityKind: EntityKind,
  state: unknown,
  before: unknown,
): Answer | null {
  const named =
    entityKind === 'group' && sameSplit(state, before) ? [] : seatsIn(entityKind, state);
  for (const seat of named) {
    const status = seats.get(seat)?.status;
    if (status !== 'active')
      return rejected(status === undefined ? 'seat_unknown' : 'seat_inactive', seat);
  }
  if (entityKind === 'comment') {
    const bill = work.entity(g, (state as CommentState).on);
    if (bill?.kind !== 'expense' || bill.deleted) return rejected('target_missing');
  }
  const had = new Set(filesIn(before));
  return filesIn(state).every((file) => had.has(file)) ? null : rejected('file_not_ready');
}

/** Adds a change whose state was checked, unless what it points to or a cap forbids it. */
export function landChecked(work: Working, group: GroupWork, change: Change): Answer {
  if (!isBare(change.state)) {
    const { entityKind, state, before } = change;
    const refused = checkReferences(work, group, entityKind, state, before);
    if (refused !== null) return refused;
  }
  const reason = work.land(group, change);
  if (reason !== null) return rejected(reason);
  return { status: 200, seq: group.row.head_seq, rev: change.rev };
}

/** Says whether a state is a deletion, which points to nothing. */
function isBare(state: unknown): boolean {
  return (state as { del?: unknown }).del === 1;
}
