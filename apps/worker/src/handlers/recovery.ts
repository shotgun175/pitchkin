import { HOT_STATEMENTS, type CodeAccountRow } from '@pitchkin/db';
import type { Recovery } from '@pitchkin/engine';
import { labelOf } from '../auth/label';
import { hashOfCode } from '../auth/recovery';
import { event, requireNoOther, signInWith, stmt } from '../auth/sign-in';
import { requireCap } from '../limits';
import { fail } from '../mw/problem';
import type { Ctx } from '../route';

/**
 * Ends the request because of its code, whatever is wrong with it. One that could have been a code counts
 * for the phone. There is no limit for everyone together: 80 random bits cannot be guessed, and one
 * stranger could use it up and keep everybody out.
 */
async function refuseCode(ctx: Ctx, possible = true): Promise<never> {
  ctx.count('recovery_fail');
  if (possible && ctx.session !== null)
    await requireCap(ctx, 'recovery_fail', ctx.session.deviceId);
  return fail('code_invalid');
}

/** Signs in with a recovery code, uses it up and tells the other devices, which stay signed in. */
export async function recover(ctx: Ctx, { code, locale }: Recovery): Promise<Response> {
  const { deps, now } = ctx;
  const hash = await hashOfCode(code);
  if (hash === null) return refuseCode(ctx, false);
  return signInWith(ctx, 'none', async () => {
    const row = await deps.db.first<CodeAccountRow>(HOT_STATEMENTS.codeByHash, hash);
    if (row === null || row.used_at !== null || row.status !== 'active') return refuseCode(ctx);
    requireNoOther(ctx, row.account_id);
    const label = labelOf(ctx);
    const mint = {
      accountId: row.account_id,
      eventSeq: row.event_seq,
      epoch: row.session_epoch,
      how: 'code' as const,
      fresh: true,
      label,
      locale,
      first: [stmt(HOT_STATEMENTS.guardCode, hash), stmt(HOT_STATEMENTS.useCode, hash, now)],
      events: [event('code.used', { l: label })],
    };
    return { name: row.display_name, mint };
  });
}
