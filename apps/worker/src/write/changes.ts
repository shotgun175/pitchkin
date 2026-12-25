import { TOMBSTONE, type PhoneOp } from '@pitchkin/engine';
import { DAY_MS } from '../day';
import { conflictSince, rejected, type Answer } from './answers';
import { checkState, landChecked } from './checks';
import type { Timed } from './input';
import { InternalError } from './internal';
import { omit } from './omit';
import type { GroupWork, Working } from './working';

type Op<K extends PhoneOp['k']> = Extract<PhoneOp, { k: K }>;

/** How long a deleted group can come back. */
export const KEPT_MS = 90 * DAY_MS;

/** Changes or deletes a bill, or deletes a comment, on the revision that is current. */
export function changeThing(
  work: Working,
  group: GroupWork,
  op: Op<'expense.put' | 'expense.delete' | 'comment.delete'>,
): Answer {
  const { g, k: kind, e: entityId, b } = op;
  const thing = work.entity(g, entityId);
  if (thing === undefined) return rejected('target_missing');
  if (b !== thing.rev) return conflictSince(work, group, thing.kind, entityId, b);
  if (thing.deleted) return rejected('target_missing');
  const draft = { kind, entityKind: thing.kind, entityId, before: thing.state };
  const checked = checkState({ ...draft, state: op.k === 'expense.put' ? op.s : TOMBSTONE });
  if (!checked.ok) return checked.answer;
  return landChecked(work, group, {
    ...draft,
    opId: op.id,
    state: checked.state,
    rev: thing.rev + 1,
    prevSeq: thing.lastSeq,
    clientAt: op.at,
  });
}

/** Puts a group away for 90 days, or brings it back. The Worker makes the state from the current one. */
export function moveGroup(
  work: Working,
  group: GroupWork,
  op: Timed<Op<'group.delete' | 'group.restore'>>,
): Answer {
  const { row, g } = group;
  if (op.b !== row.rev) return conflictSince(work, group, 'group', g, op.b);
  const away = op.k === 'group.delete';
  if (away && row.bulk_job !== null) return rejected('bulk_running');
  if (!away && row.deleted_at === null) return rejected('group_not_deleted');
  const before = work.headOf(group, 'group', g)?.state;
  const settings = omit(before ?? {}, 'del', 'why');
  const draft = { kind: op.k, entityKind: 'group' as const, entityId: g, before };
  const checked = checkState({ ...draft, state: away ? { ...settings, del: 1 } : settings });
  if (before === undefined || !checked.ok) throw new InternalError('state_misfit');
  const reason = work.land(group, {
    ...draft,
    opId: op.id,
    state: checked.state,
    rev: row.rev + 1,
    prevSeq: row.last_seq,
    clientAt: op.at,
  });
  if (reason !== null) return rejected(reason);

  const job = `purge_group:${g}`;
  row.deleted_at = away ? work.input.now : null;
  row.purge_after = away ? work.input.now + KEPT_MS : null;
  if (away) {
    if (group.via === 'guest') row.quota_guest_deletes += 1;
    else row.quota_account_deletes += 1;
    work.job({
      id: job,
      kind: 'purge_group',
      due_at: work.input.now + KEPT_MS,
      group_id: g,
      ref_id: null,
      payload: null,
    });
  } else work.cancelJob(job);
  return { status: 200, seq: row.head_seq, rev: row.rev };
}
