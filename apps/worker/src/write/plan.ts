import {
  KIND_ENTITY,
  PHONE_KINDS,
  type EntityKind,
  type OpResult,
  type PhoneOp,
} from '@pitchkin/engine';
import {
  BUSY,
  conflictAt,
  FORBIDDEN,
  invalid,
  NOT_FOUND,
  rejected,
  replayed,
  sinceOf,
  type Answer,
} from './answers';
import { changeThing, moveGroup } from './changes';
import { createGroup, createThing } from './creates';
import { isClaimed, planPatch, planRestore, planUndo } from './edits';
import { Missing, type PlanInput, type Want } from './input';
import { linkedBefore, planLink } from './links';
import { capAnswer, limitOf } from './quota';
import type { WriteSet } from './types';
import { Working, type GroupWork } from './working';

/** An op on something in a group that exists. */
type GroupOp = Exclude<PhoneOp, { k: 'group.create' | 'unsupported' | 'malformed' }>;

/** What an op is about: a thing of its group, and the revision it was made on, null when it is new. */
type Subject = { kind: EntityKind; e: string; base: number | null };

/** Finds what an op is about. */
function subjectOf(op: GroupOp): Subject {
  const kind = 'ek' in op ? op.ek : (KIND_ENTITY[op.k] as EntityKind);
  const base = 'b' in op && !(op.k === 'expense.put' && op.b === 0) ? op.b : null;
  return { kind, e: 'e' in op ? op.e : op.g, base };
}

/** The answer to an op that adds a thing whose id exists, or null: a replay only for the op that did. */
function createdBefore(
  work: Working,
  { g, seats }: GroupWork,
  { kind, e }: Subject,
  id: string,
): Answer | null {
  if (kind !== 'seat') {
    const thing = work.entity(g, e);
    if (thing === undefined) return null;
    return thing.kind === kind && thing.createdOpId === id
      ? replayed(thing.createdSeq, 1)
      : rejected('id_taken');
  }
  const seat = seats.get(e);
  if (seat === undefined) return null;
  return seat.created_op_id === id ? replayed(seat.created_seq, 1) : rejected('id_taken');
}

/**
 * The answer to an edit whose id is that of the current op, or null. It is a replay only when it asks
 * for what that op did: an id alone could be used again for something that was never stored.
 */
function editedBefore(
  work: Working,
  group: GroupWork,
  { kind, e, base }: Subject,
  op: GroupOp,
): Answer | null {
  const head = work.headOf(group, kind, e);
  if (head?.op_id !== op.id || base === null) return null;
  const patches = op.k === 'group.set' || op.k === 'seat.set';
  const same =
    head.kind === op.k &&
    head.entity_kind === kind &&
    (patches ? base < head.rev : base + 1 === head.rev) &&
    (!('u' in op) || head.undoes_seq === op.u);
  return same ? replayed(head.seq, head.rev) : rejected('id_taken');
}

/** The answer to an op that did already what it asks for, or null when it is to be planned. */
function donePreviously(
  work: Working,
  group: GroupWork,
  subject: Subject,
  op: GroupOp,
): Answer | null {
  if (op.k === 'link.set' || op.k === 'link.reset') return linkedBefore(group, op);
  if (subject.base === null) return createdBefore(work, group, subject, op.id);
  return editedBefore(work, group, subject, op);
}

/**
 * Says whether an edit landed before, and the thing changed since. The revision it names tells nothing once
 * an older ledger came back.
 */
function landedSince(
  work: Working,
  group: GroupWork,
  { kind, e, base }: Subject,
  op: GroupOp,
): boolean {
  if (base === null || op.ep !== group.row.epoch) return false;
  return sinceOf(work, group, kind, e, base).ops.some(({ op_id }) => op_id === op.id);
}

/** Says whether the thing an edit is about is there, and of the kind the op says. */
function isThere(work: Working, { g, seats }: GroupWork, { kind, e }: Subject): boolean {
  if (kind === 'group') return e === g;
  return kind === 'seat' ? seats.has(e) : work.entity(g, e)?.kind === kind;
}

/** Plans an op that passed every check that is the same for all of them. */
function planOne(work: Working, group: GroupWork, op: GroupOp): Answer {
  switch (op.k) {
    case 'seat.add':
    case 'comment.add':
      return createThing(work, group, op);
    case 'expense.put':
      return op.b === 0 ? createThing(work, group, op) : changeThing(work, group, op);
    case 'expense.delete':
    case 'comment.delete':
      return changeThing(work, group, op);
    case 'group.delete':
    case 'group.restore':
      return moveGroup(work, group, op);
    case 'group.set':
    case 'seat.set':
      return planPatch(work, group, op);
    case 'undo':
      return planUndo(work, group, op);
    case 'version.restore':
      return planRestore(work, group, op);
    case 'link.set':
    case 'link.reset':
      return planLink(work, group, op);
  }
}

/**
 * Says whether an op is a way out of what somebody else did: it brings a group back, or takes its link
 * away. Those land on a deleted group, and from a device that has read all it may read in a day.
 */
export const isWayOut = (op: PhoneOp): boolean =>
  op.k === 'group.restore' || op.k === 'link.reset' || (op.k === 'link.set' && op.link.to === null);

/** Decides one op. The first check that fails gives the answer. */
function decide(work: Working, op: PhoneOp): Answer {
  // A group that is to be made has no members yet, whose business it could be.
  if (op.k === 'malformed' && op.of === 'group.create') return invalid(op.issues);
  if (op.k === 'group.create') return createGroup(work, op);
  const group = work.group(op.g);
  if (group === undefined) return NOT_FOUND;
  if (op.k === 'malformed') return invalid(op.issues);
  if (op.k === 'unsupported' || !PHONE_KINDS.has(op.k)) return rejected('kind_not_supported');

  const subject = subjectOf(op);
  const { kind, e, base } = subject;
  const before = donePreviously(work, group, subject, op);
  if (before !== null) return before;
  if (base !== null && !isThere(work, group, subject)) return rejected('target_missing');
  if (group.row.deleted_at !== null && !isWayOut(op)) return rejected('group_deleted');
  const full = capAnswer(work, group, limitOf(op));
  if (full !== null) return full;
  // Whatever revision it is made on: nobody renames somebody who has an account. Whoever did so before the
  // claim, and heard no answer, is told that it landed: planOne shows the ops since then.
  if (
    op.k === 'seat.set' &&
    Object.hasOwn(op.p, 'name') &&
    isClaimed(group, e) &&
    !landedSince(work, group, subject, op)
  )
    return FORBIDDEN;
  // The copy the phone read was replaced by a restored one, so its revisions mean nothing here.
  if (base !== null && op.ep !== group.row.epoch)
    return conflictAt(work, work.headOf(group, kind, e));
  return planOne(work, group, op);
}

/** A part that grows with its group, wanted for an op; null stands for whatever an op of its kind may need. */
export type WantedPart = { op: PhoneOp; want: Want | null };

/**
 * Decides every op of a request, in its order, on what was read for it, and gives what to write. It
 * looks at nothing else and changes nothing.
 *
 * When an op needs a part that was not read, it and the ops after it in its group wait: `wants` lists
 * them, and the answers and the writes are of no use until all of it was read and planned once more.
 */
export function planOps(input: PlanInput): {
  results: OpResult[];
  writes: WriteSet;
  wants: WantedPart[];
} {
  const work = new Working(input);
  /** The groups that are to be made later, with the answer to the op that makes each. */
  const later = new Map<string, Answer>();
  const wants: WantedPart[] = [];
  /** The groups in which an op waits, so that nobody knows what the ones after it will find. */
  const waiting = new Set<string>();
  const decideOrWait = (op: PhoneOp): Answer => {
    if (waiting.has(op.g)) {
      wants.push({ op, want: null });
      return BUSY;
    }
    try {
      return decide(work, op);
    } catch (error) {
      if (!(error instanceof Missing)) throw error;
      waiting.add(op.g);
      wants.push({ op, want: error.want });
      return BUSY;
    }
  };
  const results = input.ops.map((op): OpResult => {
    // What is to be in such a group waits with it: to its phone, not found would be the end of it.
    const answer = later.get(op.g) ?? decideOrWait(op);
    if (answer.status === 200 && !('replay' in answer)) work.accept();
    if (op.k === 'group.create' && answer.status === 429) later.set(op.g, answer);
    return { id: op.id, ...answer } as OpResult;
  });
  return { results, writes: work.finish(), wants };
}
