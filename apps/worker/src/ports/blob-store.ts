import { DbError } from '../db/errors';
import { fail } from '../mw/problem';
import { decodeBase64, encodeBase64 } from './base64';
import { d1Db, type Db } from './db';

/** The bytes of a part. A multiple of 3, so that the texts of the parts join into one base64 text. */
export const PART_BYTES = 67_500;
/** The characters of a full part, which keep each row of an export below D1's limit for a statement. */
export const PART_CHARS = 90_000;
/** The most parts one call writes or reads. */
export const CHUNK_PARTS = 8;

/** One receipt database, which keeps the bytes of files in parts. */
export interface BlobStore {
  /** Stores bytes of a file from a part on, and gives how many parts it wrote. */
  put(
    fileId: string,
    ownerId: string,
    firstPart: number,
    bytes: Uint8Array,
    now: number,
  ): Promise<number>;
  /** The bytes of some parts of a file, or null when they are not there. */
  get(fileId: string, firstPart: number, parts: number): Promise<Uint8Array | null>;
  /** Deletes every part of some files, and gives how many there were. Files without parts are no error. */
  remove(fileIds: readonly string[]): Promise<number>;
}

/** The receipt database of a slot, or null when this Worker has none for it. */
export type BlobStores = (slot: number) => BlobStore | null;

/** Writes up to eight parts; a part that is null is not there. */
const INSERT_PARTS = `INSERT INTO blobs (file_id, part, owner_id, data, created_at)
SELECT ?1, ?2 + p.column1, ?3, p.column2, ?4
  FROM (VALUES (0, ?5), (1, ?6), (2, ?7), (3, ?8), (4, ?9), (5, ?10), (6, ?11), (7, ?12)) AS p WHERE p.column2 IS NOT NULL`;
const READ_PARTS =
  'SELECT owner_id, data FROM blobs WHERE file_id = ?1 AND part >= ?2 AND part < ?3 ORDER BY part';
const REMOVE_FILES = 'DELETE FROM blobs WHERE file_id IN (SELECT value FROM json_each(?1))';
/** Two rows are enough to see that there is more than one. */
const READ_SLOT_META = 'SELECT environment, slot FROM slot_meta LIMIT 2';

/** A stored part. */
type PartRow = { owner_id: string; data: string };

/** Throws for a number of bytes or parts that one call does not move. */
function checkSize(n: number, max: number): void {
  if (n < 1 || n > max) throw new DbError('limit', 'value');
}

/** The receipt database behind a D1 binding. It keeps the parts as base64 text. */
export class D1BlobStore implements BlobStore {
  readonly #db: Db;

  /** Creates the store on its database. */
  constructor(db: Db) {
    this.#db = db;
  }

  /**
   * Stores at most eight parts, all or none. The same bytes at the same place again are a request that
   * was sent twice, and count as written.
   *
   * @throws {DbError} Of kind unique when other bytes, or bytes of another owner, are there already.
   */
  async put(
    fileId: string,
    ownerId: string,
    firstPart: number,
    bytes: Uint8Array,
    now: number,
  ): Promise<number> {
    checkSize(bytes.byteLength, CHUNK_PARTS * PART_BYTES);
    const texts: string[] = [];
    for (let at = 0; at < bytes.byteLength; at += PART_BYTES)
      texts.push(encodeBase64(bytes.subarray(at, at + PART_BYTES)));
    const params = Array.from({ length: CHUNK_PARTS }, (_, index) => texts[index] ?? null);
    try {
      await this.#db.run(INSERT_PARTS, fileId, firstPart, ownerId, now, ...params);
    } catch (error) {
      if (!(error instanceof DbError) || error.kind !== 'unique') throw error;
      const there = await this.#read(fileId, firstPart, texts.length);
      const same = texts.every(
        (text, index) => there[index]?.data === text && there[index]?.owner_id === ownerId,
      );
      if (!same) throw error;
    }
    return texts.length;
  }

  async get(fileId: string, firstPart: number, parts: number): Promise<Uint8Array | null> {
    checkSize(parts, CHUNK_PARTS);
    const rows = await this.#read(fileId, firstPart, parts);
    return rows.length === parts ? decodeBase64(rows.map(({ data }) => data).join('')) : null;
  }

  async remove(fileIds: readonly string[]): Promise<number> {
    if (fileIds.length === 0) return 0;
    return (await this.#db.run(REMOVE_FILES, JSON.stringify(fileIds))).changes;
  }

  /** The parts that are there, in order. */
  #read(fileId: string, firstPart: number, parts: number): Promise<PartRow[]> {
    return this.#db.all<PartRow>(READ_PARTS, fileId, firstPart, firstPart + parts);
  }
}

/** The receipt databases that proved in this isolate to be the ones of their slots. */
const checked = new WeakSet<D1Database>();

/**
 * The receipt databases of an environment. The first call to each asks the database itself which
 * environment and slot it belongs to, so that a wrong binding neither reads nor writes a receipt. Only
 * a success is remembered.
 *
 * @param env The bindings: slot 1 is RECEIPTS_1, and so on.
 * @param db The ledger of the request, whose limit on queries the check counts toward. The calls
 *   themselves are counted by whoever makes them.
 */
export function receiptStores(env: Env, db: { takeFetch(): void }): BlobStores {
  const bindings = env as unknown as Readonly<Record<string, D1Database | undefined>>;
  return (slot) => {
    const database = bindings[`RECEIPTS_${slot}`];
    if (database === undefined) return null;
    const inner = d1Db(database);
    const store = new D1BlobStore(inner);
    const ready = async (): Promise<BlobStore> => {
      if (checked.has(database)) return store;
      db.takeFetch();
      const rows = await inner.all<{ environment: string; slot: number }>(READ_SLOT_META);
      const [row] = rows;
      if (rows.length !== 1 || row?.environment !== env.ENVIRONMENT || row.slot !== slot)
        fail('misconfigured');
      checked.add(database);
      return store;
    };
    return {
      put: async (...args) => (await ready()).put(...args),
      get: async (...args) => (await ready()).get(...args),
      remove: async (...args) => (await ready()).remove(...args),
    };
  };
}
