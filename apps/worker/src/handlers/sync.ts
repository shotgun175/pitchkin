import {
  isObject,
  parseWith,
  syncNames,
  SyncRequestSchema,
  syncWeight,
  type MembershipRow,
  type OpResult,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { meOf } from '../auth/alias';
import type { Session } from '../auth/session';
import { addSyncRows, hasReadAll, secondsToNextDay, SLOW_PAGE_ROWS } from '../limits';
import { readMemberships, type Membership } from '../mw/member';
import { fail } from '../mw/problem';
import { countDiag } from '../mw/usage';
import type { Ctx } from '../route';
import { accountPart } from '../sync/account';
import { configPart } from '../sync/config';
import { goneFor } from '../sync/gone';
import { pullPage, type Want } from '../sync/pull';
import { applyOps, type Applied } from '../write/apply';
import { isWayOut } from '../write/plan';

/**
 * Refuses more work than one request may bring. It reads the raw body, since checking is that work, and
 * so it knows nothing of what stands in the groups.
 */
function requireWeight({ deps }: Ctx, body: unknown): void {
  const ops = isObject(body) && Array.isArray(body['ops']) ? (body['ops'] as unknown[]) : [];
  const weight = ops.reduce<number>(
    (sum, op) => sum + syncWeight(isObject(op) ? op['s'] : null),
    0,
  );
  const allowed = deps.limits.weight;
  if (weight > allowed) fail('too_heavy', { details: { weight, allowed } });
  // A phone takes `allowed` for a weight. Without it, it halves what it sends, which fits soon.
  const names = ops.reduce<number>((sum, op) => sum + syncNames(op), 0);
  const most = deps.limits.seats;
  if (names > most) fail('too_heavy', { details: { names, most } });
}

/**
 * Applies the ops, if they are of the session that sends them. A phone that has not noticed that its
 * session changed would otherwise post what one person queued in the name of another.
 */
async function applied(ctx: Ctx, req: SyncRequest, tag: string): Promise<Applied> {
  // Who signs in as a guest keeps the device and its tag, so the account has to be the same too.
  if (req.account !== (ctx.session as Session).accountId) req = { ...req, tag: null };
  const members = await readMemberships(ctx);
  if (req.tag !== tag) {
    const results = req.ops.map(({ id }): OpResult => ({ id, status: 409, code: 'busy' }));
    return { results, heads: new Map(), created: [], members };
  }
  if (hasReadAll(ctx)) {
    // Whatever an op is about has to be read first. Who fills a group must not close its ways out.
    const ways = req.ops.filter(isWayOut);
    const done = await applyOps(ctx, members, ways);
    const answers = new Map(done.results.map((result) => [result.id, result]));
    const retry_after = secondsToNextDay(ctx);
    const results = req.ops.map(
      ({ id }): OpResult => answers.get(id) ?? { id, status: 429, code: 'daily_cap', retry_after },
    );
    return { ...done, results };
  }
  return applyOps(ctx, members, req.ops);
}

/** Where a group's ops go on for a phone, or null when it has to load the group from the start. */
function startOf(
  { limits }: Ctx['deps'],
  head: number,
  cursor: number | undefined,
  isNew: boolean,
): number | null {
  if (cursor === undefined) return isNew ? 0 : null;
  return cursor > head || head - cursor > limits.farBehind ? null : cursor;
}

/** A group as a sync lists it, as JSON text. Its balances stay as they are stored. */
function listed({ row, seatId, via, g }: Membership, boot: boolean): string {
  const rest: Omit<MembershipRow, 'balances'> = {
    g,
    seat: seatId,
    via,
    kind: row.kind,
    name: row.name,
    head_seq: row.head_seq,
    rev: row.rev,
    epoch: row.epoch,
    link_secret: row.link_secret,
    link_epoch: row.link_epoch,
    deleted_at: row.deleted_at,
    purge_after: row.purge_after,
    ...(boot ? { boot: 1 } : {}),
  };
  return `${JSON.stringify(rest).slice(0, -1)},"balances":${row.balances}}`;
}

/**
 * Takes what a phone did and gives it what others did: the one call by which a phone and the ledger
 * become the same.
 */
export async function sync(ctx: Ctx, body: unknown): Promise<Response> {
  requireWeight(ctx, body);
  const parsed = parseWith(SyncRequestSchema, body);
  if (!parsed.ok) return fail('invalid', { details: { issues: parsed.issues } });
  const req = parsed.value;
  countDiag(ctx, req.diag);

  const { deviceId, accountId } = ctx.session as Session;
  const me = await meOf(deviceId, accountId);
  const { results, created, members } = await applied(ctx, req, me.tag);

  const { cursors } = req;
  const sorted = [...members].sort((a, b) => (a.g < b.g ? -1 : 1));
  const wants: Want[] = [];
  const groups = sorted.map((member) => {
    const { g, row } = member;
    const cursor = Object.hasOwn(cursors, g) ? cursors[g] : undefined;
    const lo = startOf(ctx.deps, row.head_seq, cursor, created.includes(g));
    if (lo !== null) wants.push({ g, lo, hi: row.head_seq });
    return listed(member, lo === null);
  });
  const { pageBytes, pageRows } = ctx.deps.limits;
  const rows = hasReadAll(ctx) ? SLOW_PAGE_ROWS : pageRows;
  const page = await pullPage(ctx, wants, { rows, bytes: pageBytes });

  // A group that an op of this request could not make is not gone: its phone will send the op again.
  const unmade = req.ops.filter(
    (op, i) =>
      (op.k === 'malformed' ? op.of : op.k) === 'group.create' && results[i]?.status !== 200,
  );
  const known = new Set([...members, ...unmade].map(({ g }) => g));
  const rest: Omit<SyncReply, 'ops' | 'groups'> = {
    now: ctx.now,
    me,
    gone: await goneFor(
      ctx,
      Object.keys(cursors).filter((g) => !known.has(g)),
    ),
    results,
    more: page.more,
    account: await accountPart(ctx, req),
    config: await configPart(ctx),
  };
  addSyncRows(ctx);
  // The ops and the balances are JSON already, and stay as they are stored.
  return new Response(
    `${JSON.stringify(rest).slice(0, -1)},"groups":[${groups.join(',')}],"ops":${page.text}}`,
  );
}
