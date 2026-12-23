import { deriveId, type PhoneOp, type SeatState } from '@pitchkin/engine';
import { FORBIDDEN, rejected, replayed, type Answer } from './answers';
import { checkState, landChecked } from './checks';
import type { Timed } from './input';
import { InternalError } from './internal';
import { capAnswer } from './quota';
import { seatsIn } from './seats-in';
import type { GroupWork, Working } from './working';

type Op<K extends PhoneOp['k']> = Extract<PhoneOp, { k: K }>;

/** Starts a group: its settings, its creator's name, and the claim of that name, as three ops. */
export function createGroup(work: Working, op: Op<'group.create'>): Answer {
  const { actor, now, taken } = work.input;
  const { g, create } = op;
  if (actor.deviceKind !== 'account' || actor.accountId === null) return FORBIDDEN;
  if (create.kind !== 'group') return rejected('kind_not_supported');
  const there = taken.get(g);
  if (there !== undefined || work.group(g) !== undefined)
    return there?.firstOpId === op.id && there.createdBy === actor.accountId
      ? replayed(1, 1)
      : rejected('id_taken');
  const full = capAnswer(work, null, { wayOut: false, isReset: false });
  if (full !== null) return full;

  const { seat } = create;
  const fields = { kind: op.k, entityKind: 'group' as const, entityId: g };
  const settings = checkState({ ...fields, state: op.s, before: null });
  if (!settings.ok) return settings.answer;
  const free: SeatState = { name: seat.name, st: 'active' };
  const name = checkState({
    kind: 'seat.add',
    entityKind: 'seat',
    entityId: seat.id,
    state: free,
    before: null,
  });
  if (!name.ok) return name.answer;
  // The only name a new group can point to is its creator's.
  const stranger = seatsIn('group', settings.state).find((named) => named !== seat.id);
  if (stranger !== undefined) return rejected('seat_unknown', stranger);
  const { av, cov } = settings.state as { av?: string; cov?: string };
  if (av !== undefined || cov !== undefined) return rejected('file_not_ready');

  const group = work.addGroup(
    {
      g,
      kind: create.kind,
      name: (settings.state as { name: string }).name,
      link_secret: create.link,
      created_by: actor.accountId,
      created_at: now,
    },
    seat.id,
  );
  const claimed = { ...(name.state as SeatState), acct: actor.accountId };
  const own = { entityKind: 'seat' as const, entityId: seat.id, clientAt: op.at };
  const refused =
    work.land(group, {
      ...fields,
      opId: op.id,
      state: settings.state,
      before: null,
      rev: 1,
      prevSeq: null,
      clientAt: op.at,
    }) ??
    work.land(group, {
      ...own,
      opId: deriveId(op.id, 'seat.add'),
      kind: 'seat.add',
      state: name.state,
      before: null,
      rev: 1,
      prevSeq: null,
    }) ??
    work.land(group, {
      ...own,
      opId: deriveId(op.id, 'seat.claim'),
      kind: 'seat.claim',
      state: validClaim(seat.id, claimed, name.state),
      before: name.state,
      rev: 2,
      prevSeq: 2,
    });
  // One name and no money pass no cap.
  if (refused !== null) throw new InternalError('state_misfit');
  return { status: 200, seq: 1, rev: 1 };
}

/** The state of a claim, which the Worker makes itself. */
function validClaim(seat: string, state: SeatState, before: unknown): unknown {
  const claim = checkState({
    kind: 'seat.claim',
    entityKind: 'seat',
    entityId: seat,
    state,
    before,
  });
  if (!claim.ok) throw new InternalError('state_misfit');
  return claim.state;
}

/** Adds a thing that does not exist yet: a name, a bill or a comment. */
export function createThing(
  work: Working,
  group: GroupWork,
  op: Timed<Op<'seat.add' | 'expense.put' | 'comment.add'>>,
): Answer {
  const entityKind =
    op.k === 'seat.add' ? 'seat' : op.k === 'comment.add' ? 'comment' : ('expense' as const);
  const draft = { kind: op.k, entityKind, entityId: op.e, before: null } as const;
  const checked = checkState({ ...draft, state: op.s });
  if (!checked.ok) return checked.answer;
  return landChecked(work, group, {
    ...draft,
    opId: op.id,
    state: checked.state,
    rev: 1,
    prevSeq: null,
    clientAt: op.at,
  });
}
