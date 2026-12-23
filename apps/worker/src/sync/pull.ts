import { HOT_STATEMENTS, type OpRow } from '@pitchkin/db';
import type { Ctx } from '../route';
import { InternalError } from '../write/internal';
import { omit } from '../write/omit';

/** The ops of a group a phone wants: above lo, up to hi. */
export type Want = { g: string; lo: number; hi: number };

/** A page of ops as JSON text, how many it holds, and whether some are left. */
export type Page = { text: string; more: boolean; rows: number };

/** The columns that hold JSON, which goes into the answer as it is stored. */
const stored = ({ state, patch, delta }: OpRow): [string, string, string] => [
  state,
  patch ?? 'null',
  delta ?? 'null',
];

/** An op as JSON text. What a state holds is never parsed, however much there is of it. */
export function opText(row: OpRow): string {
  const rest = JSON.stringify(omit(row, 'state', 'patch', 'delta')).slice(0, -1);
  const [state, patch, delta] = stored(row);
  return `${rest},"state":${state},"patch":${patch},"delta":${delta}}`;
}

/**
 * The first of some ops as a JSON list, as many as a number of bytes of their text allows, but one at
 * least, however large it is.
 */
export function opsText(rows: readonly OpRow[], bytes: number): { text: string; count: number } {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let room = bytes;
  for (const row of rows) {
    const { state, patch, delta } = row;
    room -= encoder.encode(`${state}${patch ?? ''}${delta ?? ''}`).byteLength;
    if (room < 0 && parts.length > 0) break;
    parts.push(opText(row));
  }
  return { text: `[${parts.join(',')}]`, count: parts.length };
}

/**
 * Checks that rows are the next ops of the groups, each in its order and none left out. A phone that got
 * them otherwise would move its cursor past an op it never saw.
 */
function requireOrder(rows: readonly OpRow[], wants: readonly Want[], expected: number): void {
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
  if (rows.length !== expected) throw new InternalError('pull_order');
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
  if (total === 0) return { text: '[]', more: false, rows: 0 };
  const rows = await ctx.deps.db.all<OpRow>(HOT_STATEMENTS.pull, JSON.stringify(open), limits.rows);
  requireOrder(rows, open, Math.min(total, limits.rows));
  const { text, count } = opsText(rows, limits.bytes);
  return { text, more: count < total, rows: count };
}
