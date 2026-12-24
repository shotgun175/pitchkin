import { env } from 'cloudflare:workers';
import { seededRng } from '@pitchkin/testkit';
import { d1Db, type Db, type Param } from '../../src/ports/db';

/** The two tables of a receipt database, until there is a migration that makes them. */
const TABLES = [
  `CREATE TABLE IF NOT EXISTS blobs (
    owner_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    part INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (owner_id, file_id, part)
  )`,
  `CREATE TABLE IF NOT EXISTS slot_meta (
    environment TEXT NOT NULL,
    slot INTEGER NOT NULL,
    PRIMARY KEY (slot)
  )`,
] as const;

/** Makes the tables of both receipt databases, and empties them. */
export async function emptyReceipts(): Promise<void> {
  for (const database of [env.RECEIPTS_1, env.RECEIPTS_2]) {
    await database.batch(TABLES.map((sql) => database.prepare(sql)));
    await database.batch([
      database.prepare('DELETE FROM blobs'),
      database.prepare('DELETE FROM slot_meta'),
    ]);
  }
}

/** Writes a row of slot_meta. */
export async function addSlotMeta(
  database: D1Database,
  environment: string,
  slot: number,
): Promise<void> {
  await database
    .prepare('INSERT INTO slot_meta (environment, slot) VALUES (?1, ?2)')
    .bind(environment, slot)
    .run();
}

/** Every row of a receipt database, by owner and file, in the order of the parts. */
export async function blobRows(database: D1Database): Promise<Record<string, unknown>[]> {
  const { results } = await database
    .prepare('SELECT * FROM blobs ORDER BY owner_id, file_id, part')
    .all<Record<string, unknown>>();
  return results;
}

/** A receipt database that remembers what was bound to each statement. */
export function watched(database: D1Database): { db: Db; bound: Param[][] } {
  const inner = d1Db(database);
  const bound: Param[][] = [];
  const db: Db = {
    all: (sql, ...params) => (bound.push(params), inner.all(sql, ...params)),
    first: (sql, ...params) => (bound.push(params), inner.first(sql, ...params)),
    run: (sql, ...params) => (bound.push(params), inner.run(sql, ...params)),
    batch: (stmts) => (bound.push(...stmts.map(({ params }) => [...params])), inner.batch(stmts)),
  };
  return { db, bound };
}

/** Bytes that look like a photo to whoever stores them: any value, the same for the same seed. */
export function photo(length: number, seed = 1): Uint8Array {
  return seededRng(seed).fill(new Uint8Array(length));
}

/** Says whether two files hold the same bytes. To print how half a megabyte differs takes minutes. */
export function sameBytes(one: Uint8Array | null | undefined, other: Uint8Array): boolean {
  return one?.length === other.length && other.every((byte, index) => one[index] === byte);
}
