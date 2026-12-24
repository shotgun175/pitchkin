import { deriveId, type OpRecord } from '@pitchkin/engine';
import type { SeatRow } from '@pitchkin/db';
import type { Membership } from '../mw/member';
import type { Answer } from './answers';
import { moveGroup } from './changes';
import { checkState } from './checks';
import { createThing } from './creates';
import type { PlanInput } from './input';
import { InternalError } from './internal';
import type { ActiveName } from './names';
import type { WriteSet } from './types';
import { Working } from './working';

/** The row of such a name as planning takes it. A join reads none of the rest, and changes no name. */
const rowOf = (g: string, { id, name, account_id }: ActiveName): SeatRow => ({
  group_id: g,
  id,
  name,
  account_id,
  household: null,
  status: 'active',
  merged_into: null,
  rev: 0,
  last_seq: 0,
  created_seq: 0,
  created_op_id: '',
  claimed_at: null,
  created_at: 0,
});

/** A phone that joins: as whom, in what group, and what else its join does. */
export type Joining = Pick<PlanInput, 'now' | 'actor' | 'caps'> & {
  /** Its place once it is in; an account's when it only brings the group back. */
  member: Membership;
  /** What the members see in place of its id. */
  alias: string;
  /**
   * All names of the group that are in use, which only a new one needs, because it counts them; null
   * when none is added. Those that left are not needed either way: see countsOf.
   */
  names: readonly ActiveName[] | null;
  /** The current op of the group's settings. */
  settings: OpRecord;
  /** The name to add for it, whose id is the member's; null when it picked one that is there. */
  newName: string | null;
  /** Whether the group comes back from having been put away. */
  restore: boolean;
  opId: string;
};

/**
 * Plans the ops of a join: the group comes back when it was put away, the name is added when it is new,
 * and an event tells the members of a new guest. They count for the group's day and never for the device's.
 *
 * @returns What to write, or the refusal of a new name.
 */
export function planJoin(joining: Joining): { writes: WriteSet } | { refused: Answer } {
  const { member, alias, names, settings, newName, restore, opId, ...rest } = joining;
  const { g, seatId, row } = member;
  const work = new Working({
    ...rest,
    members: new Map([[g, member]]),
    aliases: new Map([[g, alias]]),
    seats: new Map([[g, (names ?? []).map((name) => rowOf(g, name))]]),
    groupOps: new Map([[g, settings]]),
    taken: new Map(),
    entities: new Map(),
    chains: new Map(),
    grants: new Map(),
    targets: new Map(),
    // A join that needs a name which was not read fails, and does not take it for one that is not there.
    read: {
      names: new Set(names === null ? [] : [g]),
      asked: new Set(),
      counted: new Set(),
      since: null,
    },
    ops: [],
  });
  const group = work.group(g);
  if (group === undefined) throw new InternalError('state_misfit');
  // The Worker makes these ops, so none has a time of the phone's clock.
  const own = { g, ep: row.epoch, at: null };

  if (restore) {
    const id = deriveId(opId, 'group.restore');
    const back = moveGroup(work, group, { ...own, id, k: 'group.restore', b: settings.rev });
    if (back.status !== 200) throw new InternalError('state_misfit');
  }
  if (newName !== null) {
    const id = deriveId(opId, 'seat.add');
    const s = { name: newName, st: 'active' };
    const added = createThing(work, group, { ...own, id, k: 'seat.add', e: seatId, s });
    if (added.status !== 200) return { refused: added };
  }
  if (member.via === 'account') return { writes: work.finish() };
  const event = { kind: 'device.join', entityKind: 'event', entityId: g, before: null } as const;
  const state = checkState({ ...event, state: { s: seatId, n: newName === null ? 0 : 1 } });
  if (!state.ok) throw new InternalError('state_misfit');
  const landed = { ...event, opId, state: state.state, rev: 0, prevSeq: null, clientAt: null };
  // An event moves no money and adds no name, so no cap is in its way.
  if (work.land(group, landed) !== null) throw new InternalError('state_misfit');
  return { writes: work.finish() };
}
