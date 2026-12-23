import { HOT_STATEMENTS, type OpRow } from '@pitchkin/db';
import { utf8Length } from '@pitchkin/engine';
import type { Ctx } from '../route';
import { InternalError } from '../write/internal';
import { omit } from '../write/omit';

/** The ops of a group a phone wants: above lo, up to hi. */
export type Want = { g: string; lo: number; hi: number };

/** A page of ops as JSON text, how many it holds, whether some are left, and what D1 counts for it. */
export type Page = { text: string; more: boolean; rows: number; rowsRead: number };

/** An op as JSON text. What a state holds is never parsed, however much there is of it. */
export function opText(row: OpRow): string {
  const rest = JSON.stringify(omit(row, 'state', 'patch', 'delta')).slice(0, -1);
  const { state, patch, delta } = row;
  return `${rest},"state":${state},"patch":${patch ?? 'null'},"delta":${delta ?? 'null'}}`;
}

/**
 * The first of some ops as a JSON list, as many as a number of bytes of their text allows, but one at
 * least, however large it is. The statements that read them stop at the same number, one op after it,
 * so there are more when it was reached.
 */
export function opsText(
  rows: readonly OpRow[],
  bytes: number,
): { text: string; count: number; isCut: boolean } {
  const parts: string[] = [];
  let room = bytes;
  for (const row of rows) {
    room -= utf8Length(`${row.state}${row.patch ?? ''}${row.delta ?? ''}`);
    if (room < 0 && parts.length > 0) break;
    parts.push(opText(row));
  }
  return { text: `[${parts.join(',')}]`, count: parts.length, isCut: room < 0 };
}

/**
 * Checks that rows are the next ops of the groups, each in its order and none left out. A phone that got
 * them otherwise would move its cursor past an op it never saw.
 */
function requireOrder(rows: readonly OpRow[], wants: readonly Want[]): void {
  let index = 0;
  let last = wants[0]?.lo ?? 0;
  for (const { group_id, seq } of rows) {
    while (last === wants[index]?.hi) {
      index += 1;
      last = wants[index]?.lo ?? 0;
    }
    if (group_id !== wants[index]?.g || seq !== last + 1) throw new InternalError('pull_order');
    last = seq;
  }
}

/** Reads one page of the ops that are wanted, group by group. It holds an op at least, however large. */
export async function pullPage(
  ctx: Ctx,
  wants: readonly Want[],
  limits: { rows: number; bytes: number } = {
    rows: ctx.deps.limits.pageRows,
    bytes: ctx.deps.limits.pageBytes,
  },
): Promise<Page> {
  const open = wants.filter(({ lo, hi }) => hi > lo);
  const total = open.reduce((sum, { lo, hi }) => sum + hi - lo, 0);
  if (total === 0) return { text: '[]', more: false, rows: 0, rowsRead: 0 };
  const list = JSON.stringify(open);
  const { pull } = HOT_STATEMENTS;
  const result = await ctx.deps.db.run(pull, list, limits.rows, limits.bytes);
  const { rowsRead } = result;
  const rows = result.rows as OpRow[];
  requireOrder(rows, open);
  const { text, count, isCut } = opsText(rows, limits.bytes);
  // Only the bytes may make a page shorter than it could be.
  if (rows.length !== Math.min(total, limits.rows) && !isCut) throw new InternalError('pull_order');
  return { text, more: count < total, rows: count, rowsRead };
}
