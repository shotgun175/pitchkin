import { HOT_STATEMENTS, type OpRow } from '@pitchkin/db';
import { UUID } from '@pitchkin/engine';
import * as v from 'valibot';
import type { Session } from '../auth/session';
import { addRowsRead, requireCap, requireRowBudget } from '../limits';
import type { Membership } from '../mw/member';
import { fail } from '../mw/problem';
import type { Stmt } from '../ports/db';
import type { Ctx } from '../route';
import { opsText, opText } from '../sync/pull';
import { InternalError } from '../write/internal';

/** Where a page starts: after an id, or at the beginning. */
export const BootstrapQuery = v.strictObject(
  { after: v.exactOptional(v.pipe(v.string('type'), v.regex(UUID, 'id'))) },
  'type',
);

/** What the first page has beside its things, as JSON text. */
function firstText(
  { limits }: Ctx['deps'],
  { row }: Membership,
  latest: readonly OpRow[],
  parts: readonly { t: string; j: string }[],
): string {
  // The op of the settings comes after all others, however old it is.
  const settings = latest.at(-1);
  // Only a group that was erased since the membership was read has none.
  if (settings?.seq !== row.last_seq) fail('not_found');
  const list = (kind: string): string =>
    parts
      .filter(({ t }) => t === kind)
      .map(({ j }) => j)
      .join(',');
  return [
    `{"group":${opText(settings)}`,
    `"seats":[${list('seat')}]`,
    `"files":[${list('file')}]`,
    `"recent":${opsText(latest.slice(0, -1), limits.recentBytes).text}`,
    `"balances":${row.balances}}`,
  ].join(',');
}

/**
 * Gives a group as it is now, page by page, each thing as the op that made it so. The head is the one
 * the membership was read at: whatever landed after it is pulled later, and what came twice does no harm.
 */
export async function bootstrap(
  ctx: Ctx,
  { after }: v.InferOutput<typeof BootstrapQuery>,
): Promise<Response> {
  const { db, limits } = ctx.deps;
  const { deviceId } = ctx.session as Session;
  const member = ctx.member as Membership;
  const { g, row } = member;
  requireRowBudget(ctx);
  if (after === undefined) await requireCap(ctx, 'bootstrap', g, deviceId);

  // One more than a page holds tells whether something is left.
  const page: Stmt = {
    sql: HOT_STATEMENTS.bootstrapPage,
    params: [g, after ?? '', limits.bootstrapRows + 1, limits.pageBytes],
  };
  const rest: Stmt[] = [
    {
      sql: HOT_STATEMENTS.recentOps,
      params: [g, limits.recentOps, row.last_seq, limits.recentBytes],
    },
    { sql: HOT_STATEMENTS.seatsAndFiles, params: [g] },
  ];
  const results = await db.batch(after === undefined ? [page, ...rest] : [page]);
  const [things = [], latest = [], parts = []] = results.map((result) => result.rows);

  const rows = things as OpRow[];
  const { text, count } = opsText(rows.slice(0, limits.bootstrapRows), limits.pageBytes);
  // The page goes from one thing to the next by their ops, so it ends early where an op is missing.
  // Whatever comes after the last thing of the last page was left out, and the phone must not be told
  // that it has the whole group. What was made after the head of this load comes with the next pull.
  const isLast = count === rows.length;
  const end = rows.at(-1)?.entity_id ?? after ?? '';
  const left = isLast ? await db.first(HOT_STATEMENTS.entityAfter, g, end, row.head_seq) : null;
  addRowsRead(ctx, db.usage.rowsRead);
  if (left !== null) throw new InternalError('pull_order');
  const head = {
    g,
    head_seq: row.head_seq,
    epoch: row.epoch,
    after: isLast ? null : (rows[count - 1]?.entity_id ?? null),
  };
  const first =
    after === undefined
      ? firstText(ctx.deps, member, latest as OpRow[], parts as { t: string; j: string }[])
      : 'null';
  // The ops are JSON already, and stay as they are stored.
  return new Response(`${JSON.stringify(head).slice(0, -1)},"ops":${text},"first":${first}}`);
}
