import type { MembershipRowDb } from '@pitchkin/db';
import type { PhoneOp } from '@pitchkin/engine';
import { nextUtcDay, utcDay } from '../day';
import type { Answer } from './answers';
import type { PlanInput } from './input';
import type { GroupWork, Working } from './working';

/** Which of a group's limits holds for a change; null when only those of its device do. */
export type GroupLimit = 'changes' | 'resets' | 'deletes' | null;

type Caps = PlanInput['caps'];

/** What a group's row counts of a day, and the day it counts them for. */
type Day = Pick<
  MembershipRowDb,
  | 'head_seq'
  | 'quota_day'
  | 'quota_base_seq'
  | 'quota_bytes'
  | 'quota_guest_resets'
  | 'quota_account_resets'
  | 'quota_guest_deletes'
  | 'quota_account_deletes'
>;

/**
 * Which limit of its group holds for an op. The ways out of what somebody else did are never closed by
 * using up the group's day. A reset and a deletion have a number of their own; to turn the link off or
 * to bring the group back has none, for these need a link or a deletion that was there before.
 */
export function limitOf(op: PhoneOp): GroupLimit {
  if (op.k === 'link.set') return op.link.to === null ? null : 'changes';
  if (op.k === 'link.reset') return 'resets';
  if (op.k === 'group.delete') return 'deletes';
  return op.k === 'group.restore' ? null : 'changes';
}

/** Says whether a device has made all the changes, or stored all the bytes, that it may in a day. */
export const isDeviceSpent = (caps: Caps, ops: number, bytes: number): boolean =>
  ops >= caps.deviceOps || bytes >= caps.deviceBytes;

/**
 * Says whether a group has used up what a change takes of its day. The row says so by itself, before
 * anything else is read, and of a day that is over nothing is used up.
 */
export function isGroupFull(
  caps: Caps,
  now: number,
  row: Day,
  via: 'account' | 'guest',
  limit: GroupLimit,
): boolean {
  if (limit === null || row.quota_day !== utcDay(now)) return false;
  const byGuest = via === 'guest';
  switch (limit) {
    case 'resets':
      return byGuest
        ? row.quota_guest_resets >= caps.guestResets
        : row.quota_account_resets >= caps.accountResets;
    case 'deletes':
      return byGuest
        ? row.quota_guest_deletes >= caps.guestDeletes
        : row.quota_account_deletes >= caps.accountDeletes;
    case 'changes': {
      const changes = row.head_seq - (row.quota_base_seq ?? row.head_seq);
      return changes >= caps.groupOps || row.quota_bytes >= caps.groupBytes;
    }
  }
}

/**
 * The refusal when the device or the group has used up what it may do in a day,
 * or null. The last change of a day may pass the bytes, since it is weighed only once it is made.
 *
 * @param group - The group of the change, or null for a new one.
 */
export function capAnswer(
  work: Working,
  group: GroupWork | null,
  limit: GroupLimit,
): Answer | null {
  const { now, caps } = work.input;
  const retry_after = Math.ceil((nextUtcDay(now) - now) / 1_000);
  if (work.isSpent) return { status: 429, code: 'daily_cap', retry_after };
  return group !== null && isGroupFull(caps, now, group.row, group.via, limit)
    ? { status: 429, code: 'group_daily_cap', retry_after }
    : null;
}
