import {
  isObject,
  isTombstone,
  isUndoable,
  undoState,
  type OpKind,
  type OpRecord,
  type PhoneOp,
} from '@pitchkin/engine';
import {
  conflictAt,
  conflictSince,
  FORBIDDEN,
  invalid,
  rejected,
  sinceOf,
  type Answer,
} from './answers';
import { checkState, landChecked } from './checks';
import { InternalError } from './internal';
import { omit } from './omit';
import type { Change, GroupWork, Working } from './working';

type Op<K extends PhoneOp['k']> = Extract<PhoneOp, { k: K }>;
/** An op that takes something back to an earlier state. */
type BackOp = Op<'undo' | 'version.restore'>;
type Fields = Readonly<Record<string, unknown>>;

/** What a phone may change of a group and of a name. Everything else in their states is the Worker's. */
const PATCHABLE = {
  group: { required: ['name', 't', 'cur', 'simp'], optional: ['defSplit', 'av', 'cov'] },
  seat: { required: ['name'], optional: ['hh'] },
} as const;

/** The kinds of ops a phone may undo. Each later part of the app adds its own. */
const UNDOABLE: ReadonlySet<OpKind> = new Set<OpKind>([
  'group.set',
  'seat.set',
  'expense.put',
  'expense.delete',
  'comment.add',
  'comment.delete',
  'undo',
  'version.restore',
]);

/** Every key a phone may change of a group or a name. */
const keysOf = (kind: 'group' | 'seat'): readonly string[] => [
  ...PATCHABLE[kind].required,
  ...PATCHABLE[kind].optional,
];

/** Says whether two states hold the same, in whatever order. */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, i) => same(item, b[i]));
  if (!isObject(a) || !isObject(b)) return a === b;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
  );
}

/** Says whether a name belongs to an account, which alone may change it, by its own profile. */
export function isClaimed({ seats }: GroupWork, e: string): boolean {
  return (seats.get(e)?.account_id ?? null) !== null;
}

/**
 * Says whether an op that landed is the very change of a group or a name that a phone sends once more: the
 * same fields with the same values, as they are stored. Its id does not say that, for the id of every op is
 * in the copy of every member, who may send anything under it.
 */
export function isSamePatch(landed: OpRecord, op: Op<'group.set' | 'seat.set'>): boolean {
  const { kind, entity_kind: entityKind, entity_id: entityId, state: before, patch } = landed;
  const keys = Object.keys(op.p);
  if (kind !== op.k || patch === null) return false;
  if (!same(Object.keys(patch).sort(), [...keys].sort())) return false;
  // Made on what it led to, the same change changes nothing.
  const removed = keys.filter((key) => op.p[key] === null);
  const state = omit({ ...before, ...op.p }, ...removed);
  const checked = checkState({ kind, entityKind, entityId, before, state });
  return checked.ok && same(checked.state, before);
}

/** The op that made something what it is. Whoever changes a thing has read it. */
function currentOp(work: Working, group: GroupWork, kind: OpRecord['entity_kind'], e: string) {
  const head = work.headOf(group, kind, e);
  if (head === undefined) throw new InternalError('state_misfit');
  return head;
}

/** The refusal of a change of a group or a name that names nothing, or what no phone may change; or null. */
export function refusedKeys(op: Op<'group.set' | 'seat.set'>): Answer | null {
  const keys = Object.keys(op.p);
  if (keys.length === 0) return invalid([{ path: 'p', code: 'empty' }]);
  const allowed = keysOf(op.k === 'group.set' ? 'group' : 'seat');
  return keys.every((key) => allowed.includes(key))
    ? null
    : invalid([{ path: 'p', code: 'unknown_key' }]);
}

/** Changes some settings of a group or some fields of a name, also beside changes of others. */
export function planPatch(
  work: Working,
  group: GroupWork,
  op: Op<'group.set' | 'seat.set'>,
): Answer {
  const kind = op.k === 'group.set' ? 'group' : 'seat';
  const e = op.k === 'group.set' ? op.g : op.e;
  const keys = Object.keys(op.p);
  const head = currentOp(work, group, kind, e);
  if (op.b > head.rev) return conflictAt(work, head);
  if (op.b < head.rev) {
    const { ops, whole } = sinceOf(work, group, kind, e, op.b);
    // An op without a patch wrote the whole state, so it changed whatever this one changes.
    const touched = ops.some(
      ({ patch }) => patch === null || keys.some((key) => Object.hasOwn(patch, key)),
    );
    if (!whole || touched) return conflictSince(work, group, kind, e, op.b);
  }

  const removed = keys.filter((key) => op.p[key] === null);
  const needed = removed.filter((key) =>
    (PATCHABLE[kind].required as readonly string[]).includes(key),
  );
  if (needed.length > 0) return invalid(needed.map((path) => ({ path, code: 'invalid' })));
  const before = head.state;
  const draft = { kind: op.k, entityKind: kind, entityId: e, before } as const;
  const checked = checkState({ ...draft, state: omit({ ...before, ...op.p }, ...removed) });
  if (!checked.ok) return checked.answer;
  const after = checked.state as Fields;
  return landChecked(work, group, {
    ...draft,
    opId: op.id,
    state: after,
    rev: head.rev + 1,
    prevSeq: head.seq,
    // As it is stored, never as it was sent.
    patch: Object.fromEntries(keys.map((key) => [key, after[key] ?? null])),
    clientAt: op.at,
  });
}

/**
 * What a thing becomes when it goes back to an old state. Of a group or a name only what a phone may
 * change goes back: a claim, a removal and a deletion are never undone this way.
 */
function backTo(kind: BackOp['ek'], old: unknown, current: Fields): Fields {
  if (kind !== 'group' && kind !== 'seat') return old as Fields;
  const keys = keysOf(kind);
  const from = old as Fields;
  return {
    ...omit(current, ...keys),
    ...Object.fromEntries(
      keys.filter((key) => Object.hasOwn(from, key)).map((key) => [key, from[key]]),
    ),
  };
}

/** Writes an old state as the new one, unless it is the name of somebody who has claimed it. */
function goBack(work: Working, group: GroupWork, op: BackOp, head: OpRecord, old: unknown): Answer {
  const before = head.state;
  const state = backTo(op.ek, old, before);
  if (op.ek === 'seat' && isClaimed(group, op.e) && state['name'] !== before['name'])
    return FORBIDDEN;
  const draft = { kind: op.k, entityKind: op.ek, entityId: op.e, before };
  const checked = checkState({ ...draft, state });
  if (!checked.ok) return checked.answer;
  if (op.k === 'version.restore' && same(checked.state, before)) return rejected('invalid');
  const change: Change = {
    ...draft,
    opId: op.id,
    state: checked.state,
    rev: head.rev + 1,
    prevSeq: head.seq,
    undoesSeq: op.u,
    clientAt: op.at,
  };
  return landChecked(work, group, change);
}

/** Undoes the last op on a thing, which must be the one the person saw. */
export function planUndo(work: Working, group: GroupWork, op: BackOp): Answer {
  const head = currentOp(work, group, op.ek, op.e);
  if (op.b !== head.rev) return conflictSince(work, group, op.ek, op.e, op.b);
  if (op.u !== head.seq) return conflictAt(work, head);
  if (!UNDOABLE.has(head.kind) || !isUndoable(head.kind)) return rejected('not_undoable');
  const { prev_seq } = head;
  const before = prev_seq === null ? null : work.opAt(group.g, prev_seq);
  // The engine refuses what is not the op before.
  return goBack(work, group, op, head, undoState(head, before ?? null));
}

/** Brings back what a thing was at one of its earlier ops, as a new revision. */
export function planRestore(work: Working, group: GroupWork, op: BackOp): Answer {
  const head = currentOp(work, group, op.ek, op.e);
  if (op.b !== head.rev) return conflictSince(work, group, op.ek, op.e, op.b);
  const target = work.opAt(group.g, op.u);
  if (target?.entity_kind !== op.ek || target.entity_id !== op.e || isTombstone(target.state))
    return rejected('target_missing');
  return goBack(work, group, op, head, target.state);
}
