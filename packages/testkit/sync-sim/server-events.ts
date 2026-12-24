import { deriveId } from '@pitchkin/engine';
import { epochBump } from '../../db/src/epoch';
import { newDevice } from '../../../apps/worker/src/auth/mint';
import { runDispatcher } from '../../../apps/worker/src/jobs/dispatcher';
import { commitWrites } from '../../../apps/worker/src/write/commit';
import { omit } from '../../../apps/worker/src/write/omit';
import { emptyWriteSet } from '../../../apps/worker/src/write/types';
import type { GroupRow, SeatRow } from './ledger';
import type { Json, World } from './model';
import type { SimPhone } from './phone';

const [MINUTE, DAY] = [60_000, 86_400_000];

/** One of a list, by any number. */
const pick = <T>(list: readonly T[], n: number): T | undefined =>
  list.length === 0 ? undefined : list[n % list.length];

const ACCOUNT = 'SELECT id FROM accounts WHERE id = ?1';
const INVITE = `INSERT INTO invites (id, secret_hash, created_by, created_at, expires_at)
  VALUES (?1, ?2, ?3, ?4, ?5)`;
const PLACES =
  'SELECT group_id AS g, seat_id AS seat FROM guest_grants WHERE device_id = ?1 AND revoked_at IS NULL';
const GROUP = 'SELECT * FROM groups WHERE id = ?1 AND purging_at IS NULL';
const SEAT = 'SELECT * FROM seats WHERE group_id = ?1 AND id = ?2';
const MARKED = 'SELECT id, head_seq FROM groups WHERE purging_at IS NOT NULL';
const STATE = 'SELECT state FROM ops WHERE group_id = ?1 AND seq = ?2';

/** What happens to a name by the server's hand, until the phones have an op of their own for it. */
type SeatChange = {
  kind: 'seat.claim' | 'seat.unclaim' | 'seat.remove';
  /** The state after it, from the one before. */
  state: (before: Json) => Json;
  /** The statement that changes the row, with the group and the name as its first two values. */
  sql: string;
  value: string | null;
  /** Signs the guests out who are that name, with the time as its third value. */
  signOut?: string;
};

/**
 * Changes a name the way the Worker writes everything: planned on what is there, guarded, in one batch.
 * False when somebody else was faster.
 */
async function changeSeat(w: World, g: string, e: string, change: SeatChange): Promise<boolean> {
  const { ledger, paused, clock } = w.server;
  const now = clock.now();
  const row = await ledger.first<GroupRow>(GROUP, g);
  const seat = await ledger.first<SeatRow>(SEAT, g, e);
  if (row === null || seat === null || row.deleted_at !== null) return false;
  const stored = await ledger.first<{ state: string }>(STATE, g, seat.last_seq);
  const before = JSON.parse(stored?.state ?? '{}') as Json;
  const [seq, rev] = [row.head_seq + 1, seat.rev + 1];
  const rest = omit(row, 'id', 'epoch', 'purging_at');
  w.since.seats.add(`${g}/${e}`);
  const { kind, state, sql, value, signOut } = change;
  const { name, household, group_id, id, merged_into, status, created_seq, created_op_id } = seat;
  const after = { group_id, id, name, household, merged_into, status, created_seq, created_op_id };
  const committed = await commitWrites(paused, now, {
    ...emptyWriteSet(),
    heads: [{ g, h: row.head_seq, del: 0 }],
    seatRevs: [{ g, e, r: seat.rev }],
    ops: [
      {
        g,
        seq,
        op_id: deriveId(w.newId(), kind),
        kind,
        entity_kind: 'seat',
        entity_id: e,
        rev,
        prev_seq: seat.last_seq,
        undoes_seq: null,
        actor_seat_id: e,
        actor_kind: 'system',
        device_id: null,
        state: JSON.stringify(state(before)),
        patch: null,
        delta: null,
        client_at: null,
        created_at: now,
        schema_v: 1,
        bundle_id: null,
      },
    ],
    seatUpdates: [{ ...after, account_id: seat.account_id, claimed_at: null, rev, last_seq: seq }],
    groupsAfter: [{ ...rest, g, head_seq: seq, last_activity_at: now }],
    last: [
      { sql, params: value === null ? [g, e] : [g, e, value] },
      ...(signOut === undefined ? [] : [{ sql: signOut, params: [g, e, now] }]),
    ],
  });
  return committed === 'ok';
}

/** Makes an invite of the first person, good for a day. */
export async function invite(w: World): Promise<{ id: string; secret: string }> {
  const { id, secret, hash } = await newDevice(w.rng);
  const now = w.clock.now();
  const creator = w.accounts.get(w.phone(0).name) ?? '';
  await w.server.ledger.run(INVITE, id, hash, creator, now, now + DAY);
  return { id, secret };
}

/** Links a name to an account that has none in the group. Its guests are signed out of it. */
export async function claim(w: World, a: number, b: number): Promise<boolean> {
  const { seats } = w.ledger;
  const login = pick([...w.accounts.keys()], b) ?? '';
  const account = w.accounts.get(login) ?? '';
  const free = seats.filter(
    (seat) =>
      seat.status === 'active' &&
      seat.account_id === null &&
      !seats.some(
        ({ group_id, account_id }) => group_id === seat.group_id && account_id === account,
      ),
  );
  const seat = pick(free, a);
  // An account may be gone with everything else that an older ledger does not have.
  const isThere = (await w.server.ledger.first(ACCOUNT, account)) !== null;
  return seat !== undefined && isThere && claimAs(w, seat.group_id, seat.id, account);
}

/** Links one name of a group to an account. Its guests are signed out of it, unless told otherwise. */
export function claimAs(
  w: World,
  g: string,
  seat: string,
  account: string,
  { isKept = false } = {},
): Promise<boolean> {
  return changeSeat(w, g, seat, {
    kind: 'seat.claim',
    state: (before) => ({ ...before, acct: account }),
    sql: 'UPDATE seats SET account_id = ?3, claimed_at = last_seq WHERE group_id = ?1 AND id = ?2',
    value: account,
    ...(isKept
      ? {}
      : {
          signOut:
            'UPDATE guest_grants SET revoked_at = ?3 WHERE group_id = ?1 AND seat_id = ?2 AND revoked_at IS NULL',
        }),
  });
}

/** A state without its account. */
const withoutAccount = (before: Json): Json => omit(before, 'acct');

/** Frees a name from its account. */
export async function unclaim(w: World, a: number): Promise<boolean> {
  const seat = pick(
    w.ledger.seats.filter(({ account_id }) => account_id !== null),
    a,
  );
  if (seat === undefined) return false;
  return changeSeat(w, seat.group_id, seat.id, {
    kind: 'seat.unclaim',
    state: withoutAccount,
    sql: 'UPDATE seats SET account_id = NULL, claimed_at = NULL WHERE group_id = ?1 AND id = ?2',
    value: null,
  });
}

/** Removes a name from its group; its bills stay. */
export async function removeSeat(w: World, a: number): Promise<boolean> {
  const seat = pick(
    w.ledger.seats.filter(({ status }) => status === 'active'),
    a,
  );
  return seat !== undefined && removeName(w, seat.group_id, seat.id);
}

/** Removes one name of a group. */
export function removeName(w: World, g: string, seat: string): Promise<boolean> {
  return changeSeat(w, g, seat, {
    kind: 'seat.remove',
    state: (before) => ({ ...before, st: 'removed' }),
    sql: "UPDATE seats SET status = 'removed' WHERE group_id = ?1 AND id = ?2",
    value: null,
  });
}

/** Signs a phone out from elsewhere. */
export async function revoke(w: World, phone: SimPhone): Promise<boolean> {
  const { device: id } = phone;
  if (id === null) return false;
  const { changes } = await w.server.ledger.run(
    'UPDATE devices SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL',
    id,
    w.clock.now(),
  );
  return changes > 0;
}

/** Lets the session of a phone run out, which nobody tells it until it asks. */
export async function expire(w: World, phone: SimPhone): Promise<boolean> {
  const { device: id } = phone;
  if (id === null) return false;
  const { changes } = await w.server.ledger.run(
    'UPDATE devices SET expires_at = ?2 WHERE id = ?1 AND expires_at > ?2',
    id,
    w.clock.now(),
  );
  return changes > 0;
}

/** Runs the jobs that are due, as the cron does each minute, some times. */
export async function runJobs(w: World, times: number): Promise<void> {
  const { clock, deps } = w.server;
  for (let run = 0; run < times; run += 1) {
    // At some minutes of an hour the run seeds jobs of its own, which are none of this story.
    const minute = Math.floor(clock.now() / MINUTE) % 60;
    if (minute >= 5 && minute < 10) clock.advance(5 * MINUTE);
    await runDispatcher(deps(), clock.now());
    const marked = await w.server.ledger.all<{ id: string; head_seq: number }>(MARKED);
    for (const { id, head_seq } of marked) if (!w.erased.has(id)) w.erased.set(id, head_seq);
    clock.advance(MINUTE);
  }
}

/** Has a group stand unused for a year, without anybody who has an account, and the sweep put it away. */
export async function dormant(w: World, a: number): Promise<boolean> {
  const live = w.ledger.groups.filter(({ deleted_at }) => deleted_at === null);
  const group = pick(live, a);
  if (group === undefined) return false;
  const { id: g } = group;
  for (const seat of w.ledger.seats)
    if (seat.group_id === g && seat.account_id !== null)
      await changeSeat(w, g, seat.id, {
        kind: 'seat.unclaim',
        state: withoutAccount,
        sql: 'UPDATE seats SET account_id = NULL, claimed_at = NULL WHERE group_id = ?1 AND id = ?2',
        value: null,
      });
  const [now, long] = [w.clock.now(), w.clock.now() - 366 * DAY];
  await w.server.ledger.batch([
    { sql: 'UPDATE groups SET last_activity_at = ?2 WHERE id = ?1', params: [g, long] },
    {
      sql: 'UPDATE devices SET last_seen_at = ?2 WHERE id IN (SELECT device_id FROM guest_grants WHERE group_id = ?1)',
      params: [g, long],
    },
    {
      sql: "INSERT INTO jobs (id, kind, due_at, created_at) VALUES ('sweep:dormant', 'sweep', ?1, ?1) ON CONFLICT (id) DO UPDATE SET due_at = excluded.due_at",
      params: [now],
    },
  ]);
  await runJobs(w, 1);
  return true;
}

/** Lets the time of a deleted group run out, and has the job that erases it take some of its steps. */
export async function purge(w: World, a: number, b: number): Promise<boolean> {
  const group = pick(
    w.ledger.groups.filter(({ deleted_at }) => deleted_at !== null),
    a,
  );
  // The runs of the cron are a minute apart, and no request takes so long: of two that go on beside each
  // other, a request sees one at most.
  if (group === undefined || (w.since.isShared && w.since.due.size > 0)) return false;
  await purgeGroup(w, group.id, w.since.isShared ? 1 : 1 + (b % 4));
  return true;
}

/** Lets the time of one group run out if it is deleted, and runs the jobs some times. */
export async function purgeGroup(w: World, g: string, times: number): Promise<void> {
  const now = w.clock.now();
  w.since.due.add(g);
  await w.server.ledger.batch([
    {
      sql: 'UPDATE groups SET purge_after = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL',
      params: [g, now],
    },
    { sql: "UPDATE jobs SET due_at = ?2 WHERE id = 'purge_group:' || ?1", params: [g, now] },
  ]);
  await runJobs(w, times);
}

/**
 * Puts an older ledger in the place of this one and moves the epochs on, as the owner does by hand. From
 * then on the model knows only what that ledger knows.
 */
export async function travel(w: World, bringBack: () => Promise<void>): Promise<void> {
  const { ledger, clock } = w.server;
  const before = await ledger.all<GroupRow>('SELECT * FROM groups');
  const heads = before.map(({ id, head_seq, epoch }) => ({ g: id, h: head_seq, ep: epoch }));
  await bringBack();
  // Nobody does this twice in a moment, and the time is the new epoch.
  clock.advance(MINUTE);
  await ledger.run(epochBump, JSON.stringify(heads), clock.now());
  for (const phone of w.phones) {
    const places = await ledger.all<{ g: string; seat: string }>(PLACES, phone.device);
    const shown = new Map((await phone.memory.groups()).map(({ id, member }) => [id, member.seat]));
    const others = places.filter(({ g, seat }) => shown.has(g) && shown.get(g) !== seat);
    w.renamed.set(phone.name, new Map(others.map(({ g }) => [g, shown.get(g) ?? ''])));
  }
  w.forget();
}
