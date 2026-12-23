import {
  isObject,
  parseWith,
  SyncRequestSchema,
  syncWeight,
  type Effect,
  type MembershipRow,
  type OpResult,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { deviceTag } from '../auth/alias';
import type { Session } from '../auth/session';
import { readMemberships, type Membership } from '../mw/member';
import { fail } from '../mw/problem';
import { countDiag } from '../mw/usage';
import type { Ctx } from '../route';
import { accountPart } from '../sync/account';
import { configPart } from '../sync/config';
import { goneFor } from '../sync/gone';
import { pullPage, type Want } from '../sync/pull';
import { applyOps, type Applied } from '../write/apply';

/** Refuses more work than one request may bring. It reads the raw body, since checking is that work. */
function requireWeight({ deps }: Ctx, body: unknown): void {
  const ops = isObject(body) && Array.isArray(body['ops']) ? (body['ops'] as unknown[]) : [];
  const weight = ops.reduce<number>(
    (sum, op) => sum + syncWeight(isObject(op) ? op['s'] : null),
    0,
  );
  const allowed = deps.limits.weight;
  if (weight > allowed) fail('too_heavy', { details: { weight, allowed } });
}

/**
 * Applies the ops, if they are of the session that sends them. A phone that has not noticed that its
 * session changed would otherwise post what one person queued in the name of another.
 */
async function applied(ctx: Ctx, req: SyncRequest, tag: string): Promise<Applied> {
  // Who signs in as a guest keeps the device and its tag, so the account has to be the same too.
  if (req.account !== (ctx.session as Session).accountId) req = { ...req, tag: null };
  const members = await readMemberships(ctx);
  if (req.tag === tag) return applyOps(ctx, members, req.ops);
  const results = req.ops.map(({ id }): OpResult => ({ id, status: 409, code: 'busy' }));
  return { results, heads: new Map(), created: [], members };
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

/** A group as a sync lists it. */
function listed({ row, seatId, via, g }: Membership, boot: boolean): MembershipRow {
  return {
    g,
    seat: seatId,
    via,
    kind: row.kind,
    name: row.name,
    head_seq: row.head_seq,
    rev: row.rev,
    epoch: row.epoch,
    balances: JSON.parse(row.balances) as Effect,
    link_secret: row.link_secret,
    link_epoch: row.link_epoch,
    deleted_at: row.deleted_at,
    purge_after: row.purge_after,
    ...(boot ? { boot: 1 } : {}),
  };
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
  const tag = await deviceTag(deviceId);
  const { results, created, members } = await applied(ctx, req, tag);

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
  const page = await pullPage(ctx, wants);

  const theirs = new Set(members.map(({ g }) => g));
  const rest: Omit<SyncReply, 'ops'> = {
    now: ctx.now,
    me: { account: accountId, tag },
    groups,
    gone: await goneFor(
      ctx,
      Object.keys(cursors).filter((g) => !theirs.has(g)),
    ),
    results,
    more: page.more,
    account: await accountPart(ctx, req),
    config: await configPart(ctx),
  };
  // The ops are JSON already, and stay as they are stored.
  return new Response(`${JSON.stringify(rest).slice(0, -1)},"ops":${page.text}}`);
}
