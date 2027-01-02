import { HOT_STATEMENTS, SWEEP_STATEMENTS, type DormantRow } from '@pitchkin/db';
import { newEntityId, SCHEMA_VERSION, utf8Length } from '@pitchkin/engine';
import { DAY_MS, utcDay } from '../day';
import { KEPT_MS } from '../write/changes';
import { commitWrites } from '../write/commit';
import { stateFit } from '../write/state-fit';
import { emptyWriteSet, type WriteSet } from '../write/types';
import { guardLease } from './lease';
import { nextWeekly } from './seed';
import type { JobDef, JobResult, LeasedJob, Run } from './types';

/** How long nobody uses a group before it is put away. */
const IDLE_MS = 365 * DAY_MS;
/** The most groups that one run puts away. */
const AT_ONCE = 50;
/** How long the sweep waits between two runs, in milliseconds. */
const RUN_MS = 60_000;
/** The meta row with which the owner stops the sweep. */
const PAUSED = 'dormant_paused';
/** After every id of a group. */
const NO_END = '~';

/** Where the sweep is: after a group, with so many at most in the next run. */
type Place = { after: string; n: number };

/** Adds to a write what puts a group away: a member's deletion, but by the server and with a reason. */
function putAway(writes: WriteSet, row: DormantRow, { deps, now }: Run): void {
  const { id: g, head_seq: head, rev, last_seq: prev } = row;
  const before = JSON.parse(row.state) as Record<string, unknown>;
  const why = row.link_secret === null ? 'dormant_nolink' : 'dormant';
  const state = { ...before, del: 1, why };
  const op = { kind: 'group.delete', entity_kind: 'group', entity_id: g } as const;
  if (stateFit({ ...op, state }, before).length > 0) {
    // One damaged group must not keep the sweep from all that come after it.
    deps.log.error({ rid: '', name: 'JobError', code: 'state_misfit' });
    return;
  }
  const [seq, until, text] = [head + 1, now + KEPT_MS, JSON.stringify(state)];
  writes.heads.push({ g, h: head, del: 0 });
  writes.ops.push({
    ...op,
    g,
    seq,
    op_id: newEntityId(deps.clock, deps.rng),
    rev: rev + 1,
    prev_seq: prev,
    undoes_seq: null,
    actor_seat_id: null,
    actor_kind: 'system',
    device_id: null,
    state: text,
    patch: null,
    delta: null,
    client_at: null,
    created_at: now,
    schema_v: SCHEMA_VERSION,
    bundle_id: null,
  });
  writes.groupsAfter.push({
    g,
    head_seq: seq,
    name: row.name,
    rev: rev + 1,
    last_seq: seq,
    balances: row.balances,
    link_secret: row.link_secret,
    link_epoch: row.link_epoch,
    join_epoch: row.join_epoch,
    deleted_at: now,
    purge_after: until,
    // Nobody used it: whoever looks at it later should see since when.
    last_activity_at: row.last_activity_at,
    // After a year without a change this is the first op of its day.
    quota_day: utcDay(now),
    quota_base_seq: head,
    quota_bytes: utf8Length(text),
    quota_guest_resets: 0,
    quota_account_resets: 0,
    quota_guest_deletes: 0,
    quota_account_deletes: 0,
  });
  writes.jobsUp.push({
    id: `purge_group:${g}`,
    kind: 'purge_group',
    due_at: until,
    group_id: g,
    ref_id: null,
    payload: null,
  });
}

/**
 * Puts away the unused groups of the next page, and gives the place to go on at; null at the end. When
 * that cannot be stored, somebody used a group a moment ago, or something is wrong with one of them. So
 * it takes half as many next time, and leaves out the one that still fails alone.
 */
async function sweepPage(job: LeasedJob, run: Run): Promise<Place | null> {
  const { deps, now } = run;
  const place = (JSON.parse(job.payload ?? 'null') as Place | null) ?? { after: '', n: AT_ONCE };
  const { after, n } = place;
  const end = await deps.db.first<{ id: string }>(SWEEP_STATEMENTS.groupsPageEnd, after);
  const rows = await deps.db.all<DormantRow>(
    SWEEP_STATEMENTS.dormantGroups,
    after,
    end?.id ?? NO_END,
    now - IDLE_MS,
    n,
  );
  const writes = emptyWriteSet();
  for (const row of rows) putAway(writes, row, run);
  if (writes.ops.length > 0) {
    // This commits before the end of the job is stored, so it brings the job's own guard. Done twice, it
    // finds the groups deleted and leaves them.
    writes.first.push(guardLease(job));
    const committed = await commitWrites(deps.db, now, writes);
    if (committed !== 'ok' && n > 1) return { after, n: Math.max(1, Math.floor(rows.length / 2)) };
    if (committed !== 'ok') {
      // Somebody uses it right now, which is a moment of any write. Only a key that exists is damage: the
      // sweep would meet it each week.
      const code = committed === 'guard' ? 'stale_guard' : 'dormant_skipped';
      deps.log.error({ rid: '', name: 'JobError', code });
    }
  }
  const last = rows.length === n ? rows.at(-1)?.id : end?.id;
  return last === undefined ? null : { after: last, n: AT_ONCE };
}

/**
 * Puts away the groups that nobody used for a year, each week: they are deleted as a member would do it,
 * can come back by their link for 90 days, and are then erased.
 */
export const sweepDormant: JobDef = {
  kind: 'sweep',
  heavy: false,
  worst: { queries: 16, written: 500 },
  pausable: true,
  run: async (job, run) => {
    const { db } = run.deps;
    const paused = await db.first<{ value: string }>(
      HOT_STATEMENTS.metaRead,
      JSON.stringify([PAUSED]),
    );
    const last = paused?.value === '1' ? null : await sweepPage(job, run);
    const result: JobResult = {
      r: 'again',
      dueAt: last === null ? nextWeekly(run.now) : run.now + RUN_MS,
      payload: last === null ? null : JSON.stringify(last),
    };
    return { result, writes: [] };
  },
};
