import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { expect } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import type { Deps } from '../../src/deps';
import { d1Db, type Db, type Param, type StmtResult } from '../../src/ports/db';
import { CountingDb } from '../../src/db/counting';
import { dumpAll, type Dump, type TableName } from './db';
import { memoryLogger } from './fakes';
import { call, type CallOptions } from './request';

/** The statements that empty what people write, children first. */
const EMPTY = [
  'DELETE FROM jobs',
  'DELETE FROM counters',
  'DELETE FROM account_events',
  'DELETE FROM guest_grants',
  'DELETE FROM contact_seats',
  'DELETE FROM contacts',
  'DELETE FROM files',
  'DELETE FROM entities',
  'DELETE FROM ops',
  'DELETE FROM seats',
  'DELETE FROM groups',
  'DELETE FROM invites',
  'DELETE FROM devices',
  'DELETE FROM passkeys',
  'DELETE FROM recovery_codes',
  'DELETE FROM auth_links',
  'DELETE FROM accounts',
  "DELETE FROM meta WHERE key IN ('owner_invite_hash', 'owner_invite_until', 'owner_setup_done')",
];

/** Empties the ledger but for the meta rows of its environment. */
export async function emptyLedger(): Promise<void> {
  await env.LEDGER.batch(EMPTY.map((sql) => env.LEDGER.prepare(sql)));
}

/** The rows of one table. */
export async function rowsOf(table: TableName): Promise<Record<string, unknown>[]> {
  return (await dumpAll())[table];
}

/** The row of a device. */
export async function deviceRow(id: string): Promise<Record<string, unknown>> {
  const row = (await rowsOf('devices')).find((each) => each['id'] === id);
  if (row === undefined) throw new Error('no such device');
  return row;
}

/** The events of an account, oldest first, their payloads parsed. */
export async function eventsOf(account: string): Promise<[string, unknown, unknown][]> {
  return (await rowsOf('account_events'))
    .filter((row) => row['account_id'] === account)
    .sort((a, b) => (a['seq'] as number) - (b['seq'] as number))
    .map((row) => [
      row['kind'] as string,
      row['device_id'],
      row['payload'] === null ? null : (JSON.parse(row['payload'] as string) as unknown),
    ]);
}

/** The jobs waiting, their payloads parsed. */
export async function jobsNow(): Promise<{ id: unknown; payload: unknown }[]> {
  return (await rowsOf('jobs')).map(({ id, payload }) => ({
    id,
    payload: JSON.parse(payload as string) as unknown,
  }));
}

/** Sets how many of a daily limit are used up on the day of the tests. */
export async function setCounter(bucket: string, n: number): Promise<void> {
  await env.LEDGER.prepare(
    'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, ?2, ?3, ?4)',
  )
    .bind(bucket, TEST_EPOCH, n, TEST_EPOCH + 86_400_000)
    .run();
}

/** What a ledger holds without the counters, which a refused call may move. */
export async function withoutCounters(): Promise<Partial<Dump>> {
  const dump: Partial<Dump> = await dumpAll();
  delete dump.counters;
  return dump;
}

/** The session cookie an answer set, as the next request sends it; undefined when it set none. */
export function cookieOf(response: Response): string | undefined {
  const cookies = response.headers.getSetCookie().filter((text) => text.startsWith('pk_s='));
  expect(cookies.length).toBeLessThanOrEqual(1);
  return cookies[0]?.slice(5).split(';')[0];
}

/** Posts to a route. */
export function post(
  path: string,
  body?: unknown,
  cookie?: string,
  headers: CallOptions['headers'] = {},
): Promise<Response> {
  return call(path, { method: 'POST', body, cookie, headers });
}

/** Lets other work happen once, right before the next batch of writes that holds a statement. */
export function beforeBatch(statement: string, work: () => Promise<unknown>, times = 1): Db {
  const inner = d1Db(env.LEDGER);
  let left = times;
  return {
    ...inner,
    batch: async (stmts) => {
      if (left > 0 && stmts.some(({ sql }) => sql === statement)) {
        left -= 1;
        await work();
      }
      return inner.batch(stmts);
    },
  };
}

/** Lets other work happen once, right before a statement is read. */
export function beforeRead(statement: string, work: () => Promise<unknown>): Db {
  const inner = d1Db(env.LEDGER);
  let left = 1;
  return {
    ...inner,
    run: async (sql: string, ...params: Param[]): Promise<StmtResult> => {
      if (left > 0 && sql === statement) {
        left -= 1;
        await work();
      }
      return inner.run(sql, ...params);
    },
  };
}

/** The parts that put a Db of a test in the place of the ledger. */
export const withDb = (db: Db): Partial<Deps> => ({ db: new CountingDb(db) });

/**
 * Checks the cost of the one call that work makes against the row of the budget table, and how often it
 * asks the database: at most 5 times, the check of the settings included, unless a test says why more.
 */
export async function expectBudget(
  scenario: string,
  put: (partial: Partial<Deps>) => void,
  work: () => Promise<Response>,
  most = 5,
): Promise<void> {
  const log = memoryLogger();
  const inner = d1Db(env.LEDGER);
  let trips = 0;
  const db = Object.fromEntries(
    Object.entries(inner).map(([name, ask]) => [
      name,
      (...args: unknown[]) => {
        trips += 1;
        return (ask as (...args: unknown[]) => unknown)(...args);
      },
    ]),
  ) as unknown as Db;
  put({ log, clock: testClock(TEST_EPOCH), ...withDb(db) });
  expect((await work()).status).toBe(200);
  // The statements of a batch are counted one by one, but the phone waits for each trip.
  expect(trips, `${scenario} asks the database at most ${most} times`).toBeLessThanOrEqual(most);
  const [line] = log.requests;
  const budget = BUDGETS[scenario];
  const { q: queries, rr = 0, rw: written } = line ?? {};
  // The rows read have a quarter to spare.
  expect({ queries, read: Math.ceil(rr * 1.25), written }, scenario).toEqual(budget);
}
