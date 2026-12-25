import { HOT_STATEMENTS, SWEEP_STATEMENTS, type GroupRow } from '@pitchkin/db';
import { effectOf, type Effect, type EntityKind, type Rng } from '@pitchkin/engine';
import type { Stmt } from '../ports/db';
import { nextWeekly } from './seed';
import { ownerAlertStmt } from './thresholds';
import type { JobDef, Run } from './types';

/** How many groups are looked at in a week. */
const GROUPS_PER_WEEK = 5;
/** How often a group is started again because it changed between two pages. */
const MAX_RESTARTS = 2;
/** The bills of a page, and those whose history is added up. */
const [PAGE_ROWS, SAMPLE, MAX_CHAIN] = [1_000, 4, 1_000];
/** How long the sweep waits between two runs, in milliseconds. */
const RUN_MS = 60_000;
/** The meta row that holds the last group that was looked at. */
const CURSOR = 'refold_cursor';

/** Sums by currency and seat. */
type Sums = Map<string, bigint>;
/** A group between two of its pages. The sums are text, since a number may not hold them. */
type Partly = {
  g: string;
  head: number;
  after: string;
  worth: number;
  restarts: number;
  sums: Record<string, string>;
};
/** What the sweep knows between two runs: the groups of this week, and the one it is at. */
type Place = { done: string[]; now?: Partly };
/** A row of sampleEntities. */
type Sampled = {
  id: string;
  kind: EntityKind;
  rev: number;
  last_seq: number;
  deleted: number;
  effect: string;
  state: string | null;
};

/** Adds an amount to a sum, exactly. It throws for one that is no whole number. */
function add(sums: Sums, cur: string, seat: string, n: string | number): void {
  const key = JSON.stringify([cur, seat]);
  sums.set(key, (sums.get(key) ?? 0n) + BigInt(n));
}

/** Adds an effect to sums, or takes it from them. */
function addAll(sums: Sums, effect: Effect | null, sign: 1 | -1): void {
  for (const [cur, seats] of Object.entries(effect ?? {}))
    for (const [seat, n] of Object.entries(seats)) add(sums, cur, seat, sign * n);
}

/** Says whether nothing is left of sums. */
const isZero = (sums: Sums): boolean => [...sums.values()].every((n) => n === 0n);

/** Says whether the balances are the sums, and nobody's money is missing in any currency. */
function balancesFit(sums: Sums, balances: Effect): boolean {
  const [rest, totals]: [Sums, Sums] = [new Map(sums), new Map()];
  addAll(rest, balances, -1);
  for (const [cur, seats] of Object.entries(balances))
    for (const n of Object.values(seats)) add(totals, cur, '', n);
  return isZero(rest) && isZero(totals);
}

/** Runs a check on stored values; one that cannot be read or counted fails it. */
function holds(check: () => boolean): boolean {
  try {
    return check();
  } catch {
    return false;
  }
}

/** A whole number from 0 up to a limit, which it never reaches unless that is 0. */
function below(rng: Rng, limit: number): number {
  const [word = 0] = new Uint32Array(rng.fill(new Uint8Array(4)).slice().buffer);
  return limit < 1 ? 0 : word % limit;
}

/**
 * Says whether some bills of a group are worth what their state and all their changes say. A history
 * that is too long to read is left out.
 */
async function sampleFits({ deps }: Run, { g, worth }: Partly): Promise<boolean> {
  const from = below(deps.rng, Math.max(worth - SAMPLE + 1, 1));
  const bills = await deps.db.all<Sampled>(HOT_STATEMENTS.sampleEntities, g, from);
  if (bills.length === 0) return true;
  const chains = await deps.db.all<{ e: string; rev: number; delta: string | null }>(
    HOT_STATEMENTS.chainDeltas,
    g,
    JSON.stringify(bills.map(({ id: e, last_seq: s }) => ({ e, s }))),
  );
  return bills.every(({ id, kind, rev, deleted, effect, state }) => {
    const changes = chains.filter(({ e }) => e === id);
    if (chains.length >= MAX_CHAIN && changes.length < rev) return true;
    return holds(() => {
      const worthNow = deleted === 1 ? null : (JSON.parse(effect) as Effect);
      const [made, left]: [Sums, Sums] = [new Map(), new Map()];
      for (const { delta } of changes) addAll(made, JSON.parse(delta ?? '{}') as Effect, 1);
      addAll(made, worthNow, -1);
      if (deleted !== 1 && state !== null) addAll(left, effectOf(kind, JSON.parse(state)), 1);
      addAll(left, worthNow, -1);
      return state !== null && changes.length === rev && isZero(made) && isZero(left);
    });
  });
}

/** What a look at a page of a group came to: it goes on, it is over, or something does not add up. */
type Looked = Partly | 'over' | 'mismatch';

/** Adds up the next page of a group, and compares everything after the last one. */
async function look(run: Run, at: Partly): Promise<Looked> {
  const { db } = run.deps;
  // One batch, so that the page and the balances are of the same moment.
  const [head, sums, page] = await db.batch([
    { sql: HOT_STATEMENTS.groupHead, params: [at.g] },
    { sql: HOT_STATEMENTS.effectSums, params: [at.g, at.after] },
    { sql: HOT_STATEMENTS.effectPage, params: [at.g, at.after] },
  ]);
  const group = head?.rows[0] as GroupRow | undefined;
  if (group === undefined || group.purging_at !== null) return 'over';
  if (at.after !== '' && at.head !== group.head_seq) {
    if (at.restarts === MAX_RESTARTS) return 'over';
    return { ...freshLook(at.g), restarts: at.restarts + 1 };
  }
  const total: Sums = new Map(Object.entries(at.sums).map(([key, n]) => [key, BigInt(n)]));
  const rows = (sums?.rows ?? []) as { cur: string; seat: string; n: string }[];
  const whole = holds(() => {
    for (const { cur, seat, n } of rows) add(total, cur, seat, n);
    return true;
  });
  if (!whole) return 'mismatch';
  const { n = 0, last, worth = 0 } = (page?.rows[0] ?? {}) as Record<string, number | string>;
  const next: Partly = {
    ...at,
    head: group.head_seq,
    after: String(last ?? ''),
    worth: at.worth + Number(worth),
    sums: Object.fromEntries([...total].map(([key, sum]) => [key, sum.toString()])),
  };
  if (n === PAGE_ROWS) return next;
  if (!holds(() => balancesFit(total, JSON.parse(group.balances) as Effect))) return 'mismatch';
  return (await sampleFits(run, next)) ? 'over' : 'mismatch';
}

/** A group nothing was read of yet. */
const freshLook = (g: string): Partly => ({
  g,
  head: 0,
  after: '',
  worth: 0,
  restarts: 0,
  sums: {},
});

/** The group whose turn it is, or null when there is none or it was looked at this week already. */
async function nextGroup({ deps }: Run, done: readonly string[]): Promise<string | null> {
  const { db } = deps;
  const cursor =
    done.at(-1) ??
    (await db.first<{ value: string }>(HOT_STATEMENTS.metaRead, JSON.stringify([CURSOR])))?.value;
  const after = (id: string): Promise<{ id: string } | null> =>
    db.first<{ id: string }>(SWEEP_STATEMENTS.nextGroup, id);
  const { id } = (await after(cursor ?? '')) ?? (await after('')) ?? {};
  return id === undefined || done.includes(id) ? null : id;
}

/**
 * Checks each week whether the balances of five groups, in turn, are what their bills and the log say. It
 * tells the owner when they are not, and repairs nothing: which of the two is wrong is for a person to see.
 */
export const sweepRefold: JobDef = {
  kind: 'sweep',
  heavy: false,
  worst: { queries: 10, written: 10 },
  pausable: false,
  run: async ({ payload }, run) => {
    const { now, deps } = run;
    const place = (JSON.parse(payload ?? 'null') as Place | null) ?? { done: [] };
    const again = (next: Place | null, writes: Stmt[]) => ({
      result: {
        r: 'again' as const,
        dueAt: next === null ? nextWeekly(now) : now + RUN_MS,
        payload: next === null ? null : JSON.stringify(next),
      },
      writes,
    });
    const g = place.now?.g ?? (await nextGroup(run, place.done));
    if (g === null) return again(null, []);
    const looked = await look(run, place.now ?? freshLook(g));
    if (typeof looked === 'object') return again({ done: place.done, now: looked }, []);
    const writes: Stmt[] = [{ sql: HOT_STATEMENTS.metaSet, params: [CURSOR, g] }];
    if (looked === 'mismatch') {
      deps.log.error({ rid: '', name: 'Refold', code: 'refold_mismatch' });
      writes.push(ownerAlertStmt('refold', now));
    }
    const done = [...place.done, g];
    return again(done.length < GROUPS_PER_WEEK ? { done } : null, writes);
  },
};
