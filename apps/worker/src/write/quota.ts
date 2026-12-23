import { nextUtcDay } from '../day';
import type { Answer } from './answers';
import type { GroupWork, Working } from './working';

/**
 * The refusal when the device or the group has used up its changes of the day, or null.
 *
 * @param ops - How many ops the change would write to the group.
 */
export function capAnswer(work: Working, group: GroupWork | null, ops: number): Answer | null {
  const { now, caps } = work.input;
  const retry_after = Math.ceil((nextUtcDay(now) - now) / 1_000);
  if (work.left < 1) return { status: 429, code: 'daily_cap', retry_after };
  if (group === null) return null;
  const { head_seq, quota_base_seq } = group.row;
  const used = head_seq - (quota_base_seq ?? head_seq);
  return used + ops > caps.groupOps ? { status: 429, code: 'group_daily_cap', retry_after } : null;
}
