import { HOT_STATEMENTS, type OpRow } from '@pitchkin/db';
import * as v from 'valibot';
import type { Session } from '../auth/session';
import { addRowsRead, requireCap, requireRowBudget, tableRows } from '../limits';
import type { Membership } from '../mw/member';
import type { Ctx } from '../route';
import { opsText } from '../sync/pull';

/** The seq a page goes back from. There is nothing before the first. */
export const HistoryQuery = v.strictObject(
  {
    before: v.pipe(
      v.string('type'),
      v.regex(/^[1-9]\d{0,15}$/, 'amount'),
      v.transform(Number),
      v.safeInteger('amount'),
      v.minValue(2, 'amount'),
    ),
  },
  'type',
);

/** Gives the ops of a group before a seq, newest first, and says whether there are older ones. */
export async function history(
  ctx: Ctx,
  { before }: v.InferOutput<typeof HistoryQuery>,
): Promise<Response> {
  const { db, limits } = ctx.deps;
  const { deviceId } = ctx.session as Session;
  const { g } = ctx.member as Membership;
  requireRowBudget(ctx);
  await requireCap(ctx, 'history', deviceId);
  const { rows, rowsRead } = await db.run(
    HOT_STATEMENTS.historyPage,
    g,
    before,
    limits.historyRows,
    limits.pageBytes,
  );
  addRowsRead(ctx, tableRows(rowsRead));
  const ops = rows as OpRow[];
  const { text, count } = opsText(ops, limits.pageBytes);
  const more = (ops[count - 1]?.seq ?? 1) > 1;
  return new Response(`{"ops":${text},"more":${more}}`);
}
