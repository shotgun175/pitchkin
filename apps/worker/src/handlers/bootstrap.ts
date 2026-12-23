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
  // The op of the settings comes on its own as well, however old it is.
  const bySeq = new Map(latest.map((op) => [op.seq, op]));
  const settings = bySeq.get(row.last_seq);
  // Only a group that was erased since the membership was read has none.
  if (settings === undefined) fail('not_found');
  const recent = [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, limits.recentOps);
  const list = (kind: string): string =>
    parts
      .filter(({ t }) => t === kind)
      .map(({ j }) => j)
      .join(',');
  return [
    `{"group":${opText(settings)}`,
    `"seats":[${list('seat')}]`,
    `"files":[${list('file')}]`,
    `"recent":${opsText(recent, limits.pageBytes).text}`,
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
  if (after === undefined) await requireCap(ctx, 'bootstrap', deviceId, g);

  // One more than a page holds tells whether something is left.
  const page: Stmt = {
    sql: HOT_STATEMENTS.bootstrapPage,
    params: [g, after ?? '', limits.bootstrapRows + 1],
  };
  const rest: Stmt[] = [
    { sql: HOT_STATEMENTS.recentOps, params: [g, limits.recentOps, row.last_seq] },
    { sql: HOT_STATEMENTS.seatsAndFiles, params: [g] },
  ];
  const results = await db.batch(after === undefined ? [page, ...rest] : [page]);
  addRowsRead(
    ctx,
    results.reduce((sum, { rowsRead }) => sum + rowsRead, 0),
  );
  const [things = [], latest = [], parts = []] = results.map((result) => result.rows);

  const rows = things as OpRow[];
  const { text, count } = opsText(rows.slice(0, limits.bootstrapRows), limits.pageBytes);
  const head = {
    g,
    head_seq: row.head_seq,
    epoch: row.epoch,
    after: count < rows.length ? (rows[count - 1]?.entity_id ?? null) : null,
  };
  const first =
    after === undefined
      ? firstText(ctx.deps, member, latest as OpRow[], parts as { t: string; j: string }[])
      : 'null';
  // The ops are JSON already, and stay as they are stored.
  return new Response(`${JSON.stringify(head).slice(0, -1)},"ops":${text},"first":${first}}`);
}
