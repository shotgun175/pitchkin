import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS, type EntityRow, type OpRow, type SeatRow } from '@pitchkin/db';
import type { OpRecord, PhoneOp } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { CountingDb } from '../../src/db/counting';
import { makeDeps } from '../../src/deps';
import { readMemberships } from '../../src/mw/member';
import type { Db } from '../../src/ports/db';
import { errorLine } from '../../src/ports/logger';
import type { Ctx } from '../../src/route';
import { applyOps } from '../../src/write/apply';
import { toOpRecord } from '../../src/write/read';
import { known, ledger, type TableName } from './db';
import { memoryLogger } from './fakes';
import { makeAccount, makeDevice, makeGrant } from './world';

/** A device of the ledger and its account, or null for a guest. */
export type Who = { device: string; account: string | null; cookie: string };

/** What a test can change of the request it applies ops in. */
export type Applying = {
  db?: Db;
  now?: number;
  opsToday?: number;
  bytesToday?: number;
  maxQueries?: number;
  capScale?: number;
};

/** A context as the pipeline makes it for a device, with its counts and its log kept. */
export function ctxOf(
  { device, account }: Who,
  {
    db = ledger(),
    now = TEST_EPOCH,
    opsToday = 0,
    bytesToday = 0,
    maxQueries,
    capScale = 1,
  }: Applying = {},
): Ctx & {
  counts: Record<string, number>;
  log: ReturnType<typeof memoryLogger>;
  /** Work that goes on after the answer; a test waits for it. */
  waiting: Promise<void>[];
} {
  const counts: Record<string, number> = {};
  const log = memoryLogger();
  const waiting: Promise<void>[] = [];
  const made = makeDeps(env as Env);
  const deps = {
    ...made,
    env: { ...made.env, capScale },
    db: new CountingDb(db, maxQueries),
    log,
  };
  return {
    req: new Request('http://localhost:5173/api/sync', { headers: { 'cf-ray': 'ray-1' } }),
    params: {},
    deps,
    now,
    session: {
      deviceId: device,
      kind: account === null ? 'guest' : 'account',
      accountId: account,
      role: account === null ? null : 'member',
      epoch: account === null ? null : 1,
      authAt: null,
      label: null,
      locale: 'en',
      lastSeenAt: now,
      accountRev: account === null ? null : 1,
      eventSeq: account === null ? null : 0,
      subscriptionEndpoint: null,
      opsToday,
      bytesToday,
      rowsToday: 0,
      cookieValue: '',
    },
    member: null,
    limits: [],
    setCookies: [],
    wait: (work) =>
      void waiting.push(
        work.then(
          () => undefined,
          (error: unknown) => log.error(errorLine('ray-1', error)),
        ),
      ),
    count: (metric, n = 1) => (counts[metric] = (counts[metric] ?? 0) + n),
    counts,
    log,
    waiting,
  };
}

/** Reads the caller's groups and applies ops, as a sync does; gives what it cost as well. */
export async function apply(who: Who, ops: readonly PhoneOp[], applying: Applying = {}) {
  const ctx = ctxOf(who, applying);
  const applied = await applyOps(ctx, await readMemberships(ctx), ops);
  await Promise.all(ctx.waiting);
  return { ...applied, usage: ctx.deps.db.usage, counts: ctx.counts, errors: ctx.log.errors };
}

/** A new account with a device. */
export async function person(name = 'Ana'): Promise<Who> {
  const account = await makeAccount({ name });
  const { id: device, cookie } = await makeDevice({ account });
  return { device, account, cookie };
}

/** A new device of a guest, with a name in a group when one is given. */
export async function visitor(g?: string, seat?: string): Promise<Who> {
  const { id: device, cookie } = await makeDevice();
  if (g !== undefined && seat !== undefined) await makeGrant(device, g, seat);
  return { device, account: null, cookie };
}

/** What the ledger holds of a group, its log as phones get it. */
export async function stored(g: string): Promise<{
  group: Record<string, unknown> | null;
  seats: SeatRow[];
  entities: EntityRow[];
  ops: OpRecord[];
}> {
  const [group, seats, entities, ops] = await env.LEDGER.batch([
    env.LEDGER.prepare('SELECT * FROM groups WHERE id = ?1').bind(g),
    env.LEDGER.prepare('SELECT * FROM seats WHERE group_id = ?1 ORDER BY id').bind(g),
    env.LEDGER.prepare('SELECT * FROM entities WHERE group_id = ?1 ORDER BY id').bind(g),
    env.LEDGER.prepare('SELECT * FROM ops WHERE group_id = ?1 ORDER BY seq').bind(g),
  ]);
  const rows = <T>(table: TableName, result: D1Result | undefined): T[] =>
    (result?.results ?? []).map((row) => known(table, row as Record<string, unknown>) as T);
  return {
    group: rows<Record<string, unknown>>('groups', group)[0] ?? null,
    seats: rows<SeatRow>('seats', seats),
    entities: rows<EntityRow>('entities', entities),
    ops: rows<OpRow>('ops', ops).map(toOpRecord),
  };
}

/**
 * A database in which something happens right before each batch that writes, or that holds another
 * statement, as often as told.
 */
export function interrupted(
  before: () => Promise<unknown>,
  times: number,
  statement: string = HOT_STATEMENTS.guardHeads,
): Db {
  const inner = ledger();
  let left = times;
  return {
    ...inner,
    batch: async (stmts) => {
      if (left > 0 && stmts.some(({ sql }) => sql === statement)) {
        left -= 1;
        await before();
      }
      return inner.batch(stmts);
    },
  };
}
