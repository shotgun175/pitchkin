import type { InviteCheckBody, InviteCheckReply } from '@pitchkin/engine';
import { checkInvite, refuseInvite } from '../auth/invite';
import { reply } from '../mw/problem';
import type { Ctx } from '../route';

/** Tells whoever holds an invite link what it is worth, and the name and group it is for. */
export async function checkInviteLink(ctx: Ctx, input: InviteCheckBody): Promise<Response> {
  const check = await checkInvite(ctx, input.id, input.secret);
  if (check.state === 'unknown') return refuseInvite(ctx);
  const { state, row } = check;
  const answer: InviteCheckReply = { state };
  if (state === 'valid' && row?.seat_name != null && row.group_name !== null) {
    answer.seat = row.seat_name;
    answer.group = row.group_name;
  }
  return reply(ctx, answer);
}
