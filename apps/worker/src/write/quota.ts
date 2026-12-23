import { nextUtcDay } from '../day';
import type { Answer } from './answers';
import type { GroupWork, Working } from './working';

/** Which of a group's limits hold for a change. */
type Kind = { wayOut: boolean; isReset: boolean };

/** Says whether a group has used up what a change takes of its day. */
function isGroupFull(
  { input: { caps } }: Working,
  { row, via }: GroupWork,
  { wayOut, isReset }: Kind,
): boolean {
  if (isReset)
    return via === 'guest'
      ? row.quota_guest_resets >= caps.guestResets
      : row.quota_account_resets >= caps.accountResets;
  if (wayOut) return false;
  const changes = row.head_seq - (row.quota_base_seq ?? row.head_seq);
  return changes >= caps.groupOps || row.quota_bytes >= caps.groupBytes;
}

/**
 * The refusal when the device or the group has used up its changes, its bytes or its resets of the day,
 * or null. The last change of a day may pass the bytes, since it is weighed only once it is made.
 *
 * @param group - The group of the change, or null for a new one.
 */
export function capAnswer(work: Working, group: GroupWork | null, kind: Kind): Answer | null {
  const { now } = work.input;
  const retry_after = Math.ceil((nextUtcDay(now) - now) / 1_000);
  if (work.isSpent) return { status: 429, code: 'daily_cap', retry_after };
  return group !== null && isGroupFull(work, group, kind)
    ? { status: 429, code: 'group_daily_cap', retry_after }
    : null;
}
