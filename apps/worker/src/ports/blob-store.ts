import type { BlobRow, SlotMetaRow } from '@pitchkin/db';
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

/**
 * One receipt database, which keeps the bytes of files in parts. A file is known by its owner and its id,
 * as in the ledger: phones choose the ids, so another owner may have a file of the same id, and neither
 * learns of the other's.
 */
export interface BlobStore {
  /** Stores bytes of a file from a part on, and gives how many parts it wrote. */
  put(
    ownerId: string,
    fileId: string,
    firstPart: number,
    bytes: Uint8Array,
    now: number,
  ): Promise<number>;
  /** The bytes of some parts of a file, or null when they are not there. */
  get(
    ownerId: string,
    fileId: string,
    firstPart: number,
    parts: number,
  ): Promise<Uint8Array | null>;
  /** Deletes every part of some files of an owner, and gives how many there were. Files without parts are no error. */
  remove(ownerId: string, fileIds: readonly string[]): Promise<number>;
}

/** The receipt database of a slot, or null when this Worker has none for it. */
export type BlobStores = (slot: number) => BlobStore | null;

/** Every statement that runs on a receipt database. */
export const BLOB_STATEMENTS = {
  /** Writes up to eight parts; a part that is null is not there. */
  insertParts: `INSERT INTO blobs (owner_id, file_id, part, data, created_at)
SELECT ?1, ?2, ?3 + p.column1, p.column2, ?4
  FROM (VALUES (0, ?5), (1, ?6), (2, ?7), (3, ?8), (4, ?9), (5, ?10), (6, ?11), (7, ?12)) AS p WHERE p.column2 IS NOT NULL`,
  readParts:
    'SELECT data FROM blobs WHERE owner_id = ?1 AND file_id = ?2 AND part >= ?3 AND part < ?4 ORDER BY part',
  removeFiles:
    'DELETE FROM blobs WHERE owner_id = ?1 AND file_id IN (SELECT value FROM json_each(?2))',
  /** Two rows are enough to see that there is more than one. */
  readSlotMeta: 'SELECT environment, slot FROM slot_meta LIMIT 2',
} as const;

/** Throws for a number that is not whole or out of its bounds: of a part, or of what one call moves. */
function checkNumber(n: number, min: number, max: number): void {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new DbError('limit', 'value');
}
/** Throws for what is not the number of a part. */
const checkPart = (n: number): void => checkNumber(n, 0, Number.MAX_SAFE_INTEGER);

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
   * @throws {DbError} Of kind unique when other bytes are there already.
   */
  async put(
    ownerId: string,
    fileId: string,
    firstPart: number,
    bytes: Uint8Array,
    now: number,
  ): Promise<number> {
    checkPart(firstPart);
    checkNumber(bytes.byteLength, 1, CHUNK_PARTS * PART_BYTES);
    const texts: string[] = [];
    for (let at = 0; at < bytes.byteLength; at += PART_BYTES)
      texts.push(encodeBase64(bytes.subarray(at, at + PART_BYTES)));
    const params = Array.from({ length: CHUNK_PARTS }, (_, index) => texts[index] ?? null);
    try {
      await this.#db.run(BLOB_STATEMENTS.insertParts, ownerId, fileId, firstPart, now, ...params);
    } catch (error) {
      if (!(error instanceof DbError) || error.kind !== 'unique') throw error;
      const there = await this.#read(ownerId, fileId, firstPart, texts.length);
      if (!texts.every((text, index) => there[index] === text)) throw error;
    }
    return texts.length;
  }

  async get(
    ownerId: string,
    fileId: string,
    firstPart: number,
    parts: number,
  ): Promise<Uint8Array | null> {
    checkPart(firstPart);
    checkNumber(parts, 1, CHUNK_PARTS);
    const texts = await this.#read(ownerId, fileId, firstPart, parts);
    return texts.length === parts ? decodeBase64(texts.join('')) : null;
  }

  async remove(ownerId: string, fileIds: readonly string[]): Promise<number> {
    if (fileIds.length === 0) return 0;
    return (await this.#db.run(BLOB_STATEMENTS.removeFiles, ownerId, JSON.stringify(fileIds)))
      .changes;
  }

  /** The texts of the parts that are there, in order. */
  async #read(
    ownerId: string,
    fileId: string,
    firstPart: number,
    parts: number,
  ): Promise<string[]> {
    const end = firstPart + parts;
    const rows = await this.#db.all<Pick<BlobRow, 'data'>>(
      BLOB_STATEMENTS.readParts,
      ownerId,
      fileId,
      firstPart,
      end,
    );
    return rows.map(({ data }) => data);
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
      const rows = await inner.all<SlotMetaRow>(BLOB_STATEMENTS.readSlotMeta);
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
