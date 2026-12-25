import {
  HOT_STATEMENTS,
  type CounterRow,
  type GroupLinkRow,
  type GuestGrantRow,
  type OpRow,
  type SeatRow,
} from '@pitchkin/db';
import {
  newEntityId,
  type Join,
  type JoinPeek,
  type JoinPeekReply,
  type JoinReply,
  type OpenSeat,
  type OpRecord,
} from '@pitchkin/engine';
import { deviceAlias } from '../auth/alias';
import { meOf } from '../auth/alias';
import { newGuest, type NewGuest } from '../auth/guest';
import { sameBytes, sha256 } from '../auth/keys';
import { DAY_MS } from '../day';
import { ownerAlertStmt } from '../jobs/thresholds';
import { nextUtcDay, refuseCap, requireCap, takeCap } from '../limits';
import type { Membership } from '../mw/member';
import { fail, reply } from '../mw/problem';
import type { Stmt } from '../ports/db';
import type { Ctx } from '../route';
import type { Answer } from '../write/answers';
import { commitWrites } from '../write/commit';
import { InternalError } from '../write/internal';
import { planJoin } from '../write/join';
import type { ActiveName } from '../write/names';
import { capsOf, toOpRecord } from '../write/read';
import type { WriteSet } from '../write/types';

const H = HOT_STATEMENTS;

/** Stands in for the secret of a group that has none. No link can hold it: a dot is not in the alphabet. */
const NO_SECRET = '.'.repeat(22);
/** How many phones that were never in a group may join it in a day of the week after a reset. */
const QUIET_JOINS = 5;

/** A group whose link was right: its row, the op of its settings, and whether it was put away. */
type Opened = { row: GroupLinkRow; settings: OpRecord; dormant: boolean };

/**
 * Opens a group by its link; null when it does not open, whatever the reason. Up to there every request
 * takes the same steps and the same statements, so neither the answer nor its cost tells a stranger
 * whether there is such a group. A group that was deleted opens only when it was put away for being
 * unused, and only until it is to be erased.
 */
async function openLink(ctx: Ctx, { group: g, secret }: JoinPeek): Promise<Opened | null> {
  const { deps, now } = ctx;
  const row = await deps.db.first<GroupLinkRow>(H.groupHead, g);
  const wanted = JSON.stringify([{ g, s: row?.last_seq ?? 0 }]);
  const op = await deps.db.first<OpRow>(H.writeGroups, wanted);
  const given = await sha256(secret);
  const right = sameBytes(given, await sha256(row?.link_secret ?? NO_SECRET));
  if (!right || row === null || op === null) return null;
  if (row.link_secret === null || row.purging_at !== null) return null;
  const settings = toOpRecord(op);
  if (row.deleted_at === null) return { row, settings, dormant: false };
  const dormant = settings.state['why'] === 'dormant';
  return dormant && now < (row.purge_after ?? 0) ? { row, settings, dormant } : null;
}

/** Says whether a guest may be a name that is in use: no account claimed it. */
const isOpen = ({ account_id }: Pick<SeatRow, 'account_id'>): boolean => account_id === null;

/**
 * All names of a group that are in use, as this isolate read them lately or else from the ledger. It
 * takes a group that was opened, so nobody gets here whose link was not compared in this request.
 */
async function namesOf(
  { deps: { db, names }, now }: Ctx,
  { row }: Opened,
): Promise<readonly ActiveName[]> {
  const kept = names.of(row, now);
  if (kept !== null) return kept;
  const read = await db.all<ActiveName>(H.activeSeats, row.id);
  names.keep(row, now, read);
  return read;
}

/** The names a guest may pick, in the order a list of people has. */
function openSeats(names: readonly ActiveName[]): OpenSeat[] {
  const { compare } = new Intl.Collator('en');
  return names
    .filter(isOpen)
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
}

/** Shows whoever has the link of a group its name and who they could be in it. It writes nothing. */
export async function peek(ctx: Ctx, link: JoinPeek): Promise<Response> {
  const opened = await openLink(ctx, link);
  if (opened === null) fail('not_found');
  const { row, dormant } = opened;
  const shown = { name: row.name, seats: openSeats(await namesOf(ctx, opened)) };
  const body: JoinPeekReply = dormant
    ? { deleted: true, restorable_until: row.purge_after ?? 0, ...shown }
    : shown;
  return reply(ctx, body);
}

/** Ends a join whose link does not open. A phone with a session may fail 10 times a day. */
async function refuseLink(ctx: Ctx): Promise<never> {
  ctx.count('join_fail');
  if (ctx.session !== null) await requireCap(ctx, 'join_fail', ctx.session.deviceId);
  return fail('not_found');
}

/** Refuses a name for a reason. */
const refuseSeat = (reason: 'seat_inactive' | 'seat_taken'): never =>
  fail('rejected', { details: { reason } });

/** A name that a join asks for or that its caller has or had, in use or not. */
type JoinSeat = ActiveName & Pick<SeatRow, 'status'>;

/** What a join is decided on, read after the head of the group, which guards the write. */
type Found = Opened & {
  /** The names of the group that this join is about, and no other. */
  seats: JoinSeat[];
  /** The name that the caller's account has in the group, or null. */
  own: string | null;
  /** The place this phone has or had. */
  grant: GuestGrantRow | null;
  /** How many phones that are new here joined today; null when the link was not reset lately. */
  newJoins: number | null;
};

/** The day of the counter of new phones. */
const dayOf = (now: number): { start: number; end: number } => {
  const end = nextUtcDay(now);
  return { start: end - DAY_MS, end };
};

/** The counter of the phones that are new in a group, which starts again when an account resets the link. */
const freshBucket = ({ id, join_epoch }: GroupLinkRow): string => `newjoin:${id}:${join_epoch}`;

/** The id of the name that a join asks for: of one that is there, or of its own, which may be there too. */
const askedFor = ({ seat, newSeat }: Join): string => seat ?? newSeat?.id ?? '';

/** Opens the group and reads what a join needs of it. */
async function find(ctx: Ctx, input: Join): Promise<Found> {
  const { deps, now, session } = ctx;
  const opened = (await openLink(ctx, input)) ?? (await refuseLink(ctx));
  const g = opened.row.id;
  const [watch, fresh] = [`reset_watch:${g}`, freshBucket(opened.row)];
  const counters = [
    { b: watch, w: 0 },
    { b: fresh, w: dayOf(now).start },
  ];
  const statements: Stmt[] = [
    {
      sql: H.joinSeats,
      params: [g, askedFor(input), session?.deviceId ?? null, session?.accountId ?? null],
    },
    { sql: H.countersRead, params: [JSON.stringify(counters)] },
  ];
  if (session !== null) statements.push({ sql: H.grantOf, params: [session.deviceId, g] });
  const [seats, counts, grants] = await deps.db.batch(statements);
  const rows = (counts?.rows ?? []) as CounterRow[];
  const people = (seats?.rows ?? []) as JoinSeat[];
  const accountId = session?.accountId ?? null;
  const isOwn = ({ account_id, status }: JoinSeat): boolean =>
    accountId !== null && account_id === accountId && status === 'active';
  // The sweep deletes a watch that is over some time later.
  const watched = rows.some(({ bucket, expires_at }) => bucket === watch && expires_at > now);
  return {
    ...opened,
    seats: people,
    own: people.find(isOwn)?.id ?? null,
    grant: (grants?.rows[0] as GuestGrantRow | undefined) ?? null,
    newJoins: watched ? (rows.find(({ bucket }) => bucket === fresh)?.n ?? 0) : null,
  };
}

/**
 * The name the caller holds already, for which nothing is to be done, or null: the one its account
 * claimed, whatever it picked, or the one its phone is a guest as, picked again. A new name that has the
 * id of that one, or is called the same, was sent twice, and must not become a second one. In a group that was put away nobody is done:
 * it has to come back first.
 */
function heldSeat({ row, seats, own, grant, dormant }: Found, input: Join): string | null {
  if (dormant) return null;
  if (own !== null) return own;
  if (grant === null || grant.revoked_at !== null) return null;
  if (grant.link_epoch !== row.link_epoch) return null;
  const held = seats.find(({ id }) => id === grant.seat_id);
  if (held?.status !== 'active' || !isOpen(held)) return null;
  return held.id === askedFor(input) || held.name === input.newSeat?.name ? held.id : null;
}

/** Checks that a phone may be the name it picked. */
function requireOpen(seats: readonly JoinSeat[], picked: string): string {
  const seat = seats.find(({ id }) => id === picked);
  if (seat?.status !== 'active') return refuseSeat('seat_inactive');
  return isOpen(seat) ? seat.id : refuseSeat('seat_taken');
}

/** Ends the request with the refusal of a new name. */
function refuseName(refused: Answer): never {
  if (refused.status !== 422) throw new InternalError('state_misfit');
  return fail(refused.code, { details: { reason: refused.reason } });
}

/** The device that joins: that of the session, or the new one. */
const deviceOf = ({ session }: Ctx, guest: NewGuest | null): string =>
  session?.deviceId ?? guest?.id ?? '';

/**
 * Everything a join writes: the phone when it is new, the ops, its place, and a count to watch. Whoever
 * has a name of their account there brings the group back as that, and needs no place.
 */
async function writesOf(
  ctx: Ctx,
  input: Join,
  found: Found,
  guest: NewGuest | null,
): Promise<{ seat: string; writes: WriteSet }> {
  const { deps, now, session } = ctx;
  const { row, settings, dormant, seats, own, grant, newJoins } = found;
  const { id: g } = row;
  const asked = askedFor(input);
  // A new name whose id is there was added by this join before, when the answer was lost: it is picked now,
  // whatever it is called since.
  const isNew = input.newSeat !== undefined && !seats.some(({ id }) => id === asked);
  const newName = own === null && isNew ? (input.newSeat?.name ?? null) : null;
  const seatId = own ?? (isNew ? asked : requireOpen(seats, asked));
  const via = own === null ? 'guest' : 'account';
  const deviceId = deviceOf(ctx, guest);
  const deviceKind = session?.kind ?? 'guest';
  const member: Membership = {
    g,
    seatId,
    via,
    row: { ...row, seat_id: seatId, via },
  };
  const plan = planJoin({
    now,
    actor: {
      deviceKind,
      accountId: session?.accountId ?? null,
      deviceId,
      opsToday: session?.opsToday ?? 0,
      bytesToday: session?.bytesToday ?? 0,
    },
    caps: capsOf(deps, deviceKind),
    member,
    alias: await deviceAlias(g, deviceId),
    names: newName === null ? null : await namesOf(ctx, found),
    settings,
    newName,
    restore: dormant,
    opId: newEntityId(deps.clock, deps.rng),
  });
  if ('refused' in plan) return refuseName(plan.refused);
  const { writes } = plan;
  if (own !== null) return { seat: seatId, writes };
  if (guest !== null) writes.first.push(guest.insert);
  writes.last.push({ sql: H.upsertGrant, params: [deviceId, g, seatId, row.link_epoch, now] });
  if (newJoins !== null && grant === null) {
    const { start, end } = dayOf(now);
    writes.last.push({
      sql: H.counterTake,
      params: [freshBucket(row), start, end, Number.MAX_SAFE_INTEGER],
    });
    if (newJoins >= QUIET_JOINS) writes.last.push(ownerAlertStmt('join_after_reset', now));
  }
  return { seat: seatId, writes };
}

/**
 * Takes one of the joins of a day. A group has some for phones that are new to it, and as many again
 * when an account resets its link, but not when a guest does, who could go on and on that way. A phone
 * that is or was in it has a few of its own there, so strangers with an old link cannot use up its way
 * back. An account that has a name there does not join.
 */
async function requireJoin(ctx: Ctx, { row, own, grant }: Found): Promise<void> {
  if (own !== null) return;
  if (grant !== null) return requireCap(ctx, 'rejoin', row.id, grant.device_id);
  if (await takeCap(ctx, 'join', row.id, String(row.join_epoch))) return;
  ctx.count('join_cap');
  await ctx.deps.db.batch([ownerAlertStmt('join_cap', ctx.now)]);
  refuseCap(ctx, 'join');
}

/** Answers a join with the place in the group, and with who the phone is now. */
async function welcome(
  ctx: Ctx,
  group: string,
  seat: string,
  guest: NewGuest | null,
): Promise<Response> {
  const me = await meOf(deviceOf(ctx, guest), ctx.session?.accountId ?? null);
  return reply(ctx, { group, seat, me } satisfies JoinReply);
}

/**
 * Joins a group by its link, as one of its names or as a new one, and gives a phone without a session
 * one of its own. The session, the name and everything about the place come from what was read here, and
 * the write lands only on the group as it was read: when somebody else changed it, all of it is read and
 * checked once more.
 */
export async function join(ctx: Ctx, input: Join): Promise<Response> {
  const { deps, now, session } = ctx;
  const { group: g } = input;
  let guest: NewGuest | null = null;
  let stale: 'guard' | 'unique' | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const found = await find(ctx, input);
    const held = heldSeat(found, input);
    if (held !== null) return welcome(ctx, g, held, guest);
    if (found.dormant && input.restore !== true) fail('conflict');
    if (session === null) guest ??= await newGuest(ctx, input.locale);
    const { seat, writes } = await writesOf(ctx, input, found, guest);
    // Whatever refuses a join has been checked by now, so only one that is to land takes from the cap.
    if (stale === null) await requireJoin(ctx, found);
    const committed = await commitWrites(deps.db, now, writes);
    if (committed !== 'ok') {
      stale = committed;
      continue;
    }
    if (guest !== null) ctx.setCookies.push(guest.cookie);
    ctx.count('ops', writes.ops.length);
    const { newJoins, own, grant } = found;
    if (own !== null) return welcome(ctx, g, seat, guest);
    ctx.count('join');
    if (newJoins !== null && grant === null && newJoins >= QUIET_JOINS)
      ctx.count('join_after_reset');
    return welcome(ctx, g, seat, guest);
  }
  ctx.wait(Promise.reject(new InternalError(`stale_${stale ?? 'guard'}`)));
  return fail('busy');
}
