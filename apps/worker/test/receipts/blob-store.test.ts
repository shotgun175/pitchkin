import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { decodeBase64 } from '../../src/ports/base64';
import {
  CHUNK_PARTS,
  D1BlobStore,
  PART_BYTES,
  PART_CHARS,
  receiptStores,
} from '../../src/ports/blob-store';
import { d1Db } from '../../src/ports/db';
import { errorLine } from '../../src/ports/logger';
import {
  addSlotMeta,
  blobRows,
  emptyReceipts,
  photo,
  sameBytes,
  watched,
} from '../helpers/receipts';

const [FILE, OTHER] = ['file-1', 'file-2'];
const [OWNER, STRANGER] = ['group-1', 'group-2'];
const NOW = 1_792_022_400_000;
const CHUNK = CHUNK_PARTS * PART_BYTES;

beforeEach(emptyReceipts);

const store = (): D1BlobStore => new D1BlobStore(d1Db(env.RECEIPTS_1));
/** Stores bytes of the file from a part on. */
const put = (bytes: Uint8Array, firstPart = 0): Promise<number> =>
  store().put(OWNER, FILE, firstPart, bytes, NOW);

describe('the parts of a file', () => {
  it.each([
    [1, 1],
    [67_500, 1],
    [67_501, 2],
    [540_000, 8],
  ])('come back byte for byte: %i bytes in %i parts', async (length, parts) => {
    const bytes = photo(length);
    expect(await put(bytes)).toBe(parts);
    expect(sameBytes(await store().get(OWNER, FILE, 0, parts), bytes)).toBe(true);
    const rows = await blobRows(env.RECEIPTS_1);
    expect(rows.map((row) => row['part'])).toEqual(Array.from({ length: parts }, (_, i) => i));
    for (const row of rows)
      expect(row).toMatchObject({ file_id: FILE, owner_id: OWNER, created_at: NOW });
  });

  it('are at most eight in one call, and at least one byte', async () => {
    const { db, bound } = watched(env.RECEIPTS_1);
    for (const length of [0, CHUNK + 1])
      await expect(
        new D1BlobStore(db).put(OWNER, FILE, 0, photo(length), NOW),
      ).rejects.toMatchObject({ kind: 'limit', code: 'value' });
    for (const parts of [0, 9])
      await expect(new D1BlobStore(db).get(OWNER, FILE, 0, parts)).rejects.toMatchObject({
        kind: 'limit',
        code: 'value',
      });
    expect(bound).toEqual([]);
  });

  it.each([-1, 0.5, Number.NaN, 2 ** 53])('do not start at %d', async (first) => {
    const { db, bound } = watched(env.RECEIPTS_1);
    const refusal = { kind: 'limit', code: 'value' };
    const one = new D1BlobStore(db);
    await expect(one.put(OWNER, FILE, first, photo(1), NOW)).rejects.toMatchObject(refusal);
    await expect(one.get(OWNER, FILE, first, 1)).rejects.toMatchObject(refusal);
    await expect(one.get(OWNER, FILE, 0, 1.5)).rejects.toMatchObject(refusal);
    expect(bound).toEqual([]);
  });

  it('go on where the last call ended', async () => {
    const [first, second] = [photo(CHUNK, 1), photo(PART_BYTES + 7, 2)];
    expect(await put(first)).toBe(8);
    expect(await put(second, 8)).toBe(2);
    expect(sameBytes(await store().get(OWNER, FILE, 0, 8), first)).toBe(true);
    expect(sameBytes(await store().get(OWNER, FILE, 8, 2), second)).toBe(true);
    // Only what was asked for, though more follows.
    const middle = first.slice(2 * PART_BYTES, 5 * PART_BYTES);
    expect(sameBytes(await store().get(OWNER, FILE, 2, 3), middle)).toBe(true);
    expect(sameBytes(await store().get(OWNER, FILE, 9, 1), second.slice(PART_BYTES))).toBe(true);
  });

  it('are texts of at most 90,000 characters, which join into one', async () => {
    const { db, bound } = watched(env.RECEIPTS_1);
    const bytes = photo(CHUNK);
    await new D1BlobStore(db).put(OWNER, FILE, 0, bytes, NOW);
    const lengths = bound.flat().map((value) => (typeof value === 'string' ? value.length : 0));
    expect(Math.max(...lengths)).toBe(PART_CHARS);
    expect(PART_CHARS).toBe(90_000);
    const joined = (await blobRows(env.RECEIPTS_1)).map((row) => row['data']).join('');
    expect(sameBytes(decodeBase64(joined), bytes)).toBe(true);
  });

  it('are written with one statement, and read with one', async () => {
    const { db, bound } = watched(env.RECEIPTS_1);
    await new D1BlobStore(db).put(OWNER, FILE, 0, photo(CHUNK), NOW);
    expect(bound).toHaveLength(1);
    await new D1BlobStore(db).get(OWNER, FILE, 0, 8);
    expect(bound).toHaveLength(2);
  });

  it('are not given when one is missing, wherever it is', async () => {
    await put(photo(3 * PART_BYTES));
    expect(await store().get(OWNER, FILE, 0, 4)).toBeNull();
    expect(await store().get(OWNER, OTHER, 0, 1)).toBeNull();
    await env.RECEIPTS_1.prepare('DELETE FROM blobs WHERE part = 1').run();
    expect(await store().get(OWNER, FILE, 0, 3)).toBeNull();
    expect(
      sameBytes(await store().get(OWNER, FILE, 2, 1), photo(3 * PART_BYTES).slice(2 * PART_BYTES)),
    ).toBe(true);
  });
});

it('says by a code that a stored part is damaged', async () => {
  await put(photo(5));
  await env.RECEIPTS_1.prepare("UPDATE blobs SET data = 'a*b='").run();
  const error: unknown = await store()
    .get(OWNER, FILE, 0, 1)
    .catch((e: unknown) => e);
  expect(errorLine('', error).code).toBe('base64');
});

describe('parts that are there already', () => {
  it('count as written when a request comes again with the same bytes', async () => {
    const bytes = photo(PART_BYTES + 1);
    await put(bytes);
    const before = await blobRows(env.RECEIPTS_1);
    expect(await store().put(OWNER, FILE, 0, bytes, NOW + 5)).toBe(2);
    expect(await blobRows(env.RECEIPTS_1)).toEqual(before);
  });

  it.each([
    ['other bytes', photo(PART_BYTES + 1, 2)],
    ['another last part', Uint8Array.of(...photo(PART_BYTES), 9)],
    ['more parts than there are', photo(2 * PART_BYTES + 1)],
  ])('refuse %s, and stay as they were', async (_, bytes) => {
    await put(photo(PART_BYTES + 1));
    const before = await blobRows(env.RECEIPTS_1);
    await expect(put(bytes)).rejects.toMatchObject({ kind: 'unique' });
    expect(await blobRows(env.RECEIPTS_1)).toEqual(before);
  });

  it('are not read back after any other failure', async () => {
    await env.RECEIPTS_1.prepare('ALTER TABLE blobs RENAME TO away').run();
    try {
      const { db, bound } = watched(env.RECEIPTS_1);
      await expect(new D1BlobStore(db).put(OWNER, FILE, 0, photo(1), NOW)).rejects.toMatchObject({
        kind: 'other',
      });
      expect(bound).toHaveLength(1);
    } finally {
      await env.RECEIPTS_1.prepare('ALTER TABLE away RENAME TO blobs').run();
    }
  });
});

describe('two owners whose files have one id', () => {
  const [mine, theirs] = [photo(PART_BYTES + 1, 1), photo(9, 2)];
  /** The rows of an owner. */
  const rowsOf = async (owner: string): Promise<unknown[]> =>
    (await blobRows(env.RECEIPTS_1)).filter((row) => row['owner_id'] === owner);
  beforeEach(async () => {
    expect(await put(mine)).toBe(2);
    // It is not refused: that would tell the other owner that the file is there.
    expect(await store().put(STRANGER, FILE, 0, theirs, NOW)).toBe(1);
  });

  it('each get their own bytes back', async () => {
    expect(sameBytes(await store().get(OWNER, FILE, 0, 2), mine)).toBe(true);
    expect(await store().get(STRANGER, FILE, 0, 1)).toEqual(theirs);
    // Not even the parts that only the other one has.
    expect(await store().get(STRANGER, FILE, 1, 1)).toBeNull();
    expect(await store().get('group-3', FILE, 0, 1)).toBeNull();
  });

  it('each may send their own again, and nothing else', async () => {
    const before = await blobRows(env.RECEIPTS_1);
    expect(await put(mine)).toBe(2);
    expect(await store().put(STRANGER, FILE, 0, theirs, NOW)).toBe(1);
    await expect(store().put(STRANGER, FILE, 0, mine, NOW)).rejects.toMatchObject({
      kind: 'unique',
    });
    expect(await blobRows(env.RECEIPTS_1)).toEqual(before);
  });

  it.each([
    [OWNER, STRANGER, 2],
    [STRANGER, OWNER, 1],
  ])('lose only their own when %s deletes', async (who, other, parts) => {
    const before = await rowsOf(other);
    expect(await store().remove(who, [FILE])).toBe(parts);
    expect(await rowsOf(who)).toEqual([]);
    expect(await rowsOf(other)).toEqual(before);
  });
});

describe('deleting files', () => {
  it('takes every part of the files it is given and of no other', async () => {
    await put(photo(CHUNK));
    await put(photo(5), 8);
    for (const [id, length] of [
      [OTHER, 9],
      ['file-10', 3],
    ] as const)
      await store().put(OWNER, id, 0, photo(length), NOW);
    expect(await store().remove(OWNER, [FILE, 'file-10', 'never-there'])).toBe(10);
    expect((await blobRows(env.RECEIPTS_1)).map((row) => row['file_id'])).toEqual([OTHER]);
    expect(await store().remove(OWNER, [FILE])).toBe(0);
  });

  it('asks nothing for no files', async () => {
    const { db, bound } = watched(env.RECEIPTS_1);
    expect(await new D1BlobStore(db).remove(OWNER, [])).toBe(0);
    expect(bound).toEqual([]);
  });
});

describe('the receipt database of a slot', () => {
  /** The bindings as a new isolate gets them: what was checked before does not count. */
  const isolate = (environment = 'dev') => {
    const fresh = (database: D1Database): D1Database =>
      ({
        prepare: (sql: string) => database.prepare(sql),
        batch: (stmts: D1PreparedStatement[]) => database.batch(stmts),
      }) as D1Database;
    return {
      ENVIRONMENT: environment,
      RECEIPTS_1: fresh(env.RECEIPTS_1),
      RECEIPTS_2: fresh(env.RECEIPTS_2),
    } as unknown as Env;
  };
  const counter = (): CountingDb => new CountingDb(d1Db(env.LEDGER));
  const MISCONFIGURED = { status: 503, code: 'misconfigured' };

  it('is the binding with its number, and null when there is none', async () => {
    await addSlotMeta(env.RECEIPTS_1, 'dev', 1);
    await addSlotMeta(env.RECEIPTS_2, 'dev', 2);
    const stores = receiptStores(isolate(), counter());
    for (const slot of [0, 3, -1, 1.5]) expect(stores(slot), String(slot)).toBeNull();
    await stores(1)?.put(OWNER, FILE, 0, photo(5), NOW);
    await stores(2)?.put(OWNER, OTHER, 0, photo(6), NOW);
    expect((await blobRows(env.RECEIPTS_1)).map((row) => row['file_id'])).toEqual([FILE]);
    expect((await blobRows(env.RECEIPTS_2)).map((row) => row['file_id'])).toEqual([OTHER]);
    expect(await stores(2)?.get(OWNER, OTHER, 0, 1)).toEqual(photo(6));
    expect(await stores(1)?.remove(OWNER, [FILE])).toBe(1);
  });

  it.each<[string, [string, number][]]>([
    ['no row', []],
    [
      'two rows',
      [
        ['dev', 1],
        ['dev', 2],
      ],
    ],
    ['another slot', [['dev', 2]]],
    ['another environment', [['prod', 1]]],
  ])('is refused with %s in slot_meta, for every call', async (_, rows) => {
    await store().put(OWNER, FILE, 0, photo(5), NOW);
    for (const [environment, slot] of rows) await addSlotMeta(env.RECEIPTS_1, environment, slot);
    const before = await blobRows(env.RECEIPTS_1);
    const slot = receiptStores(isolate(), counter())(1);
    await expect(slot?.put(OWNER, OTHER, 0, photo(5), NOW)).rejects.toMatchObject(MISCONFIGURED);
    await expect(slot?.get(OWNER, FILE, 0, 1)).rejects.toMatchObject(MISCONFIGURED);
    await expect(slot?.remove(OWNER, [FILE])).rejects.toMatchObject(MISCONFIGURED);
    expect(await blobRows(env.RECEIPTS_1)).toEqual(before);
  });

  it('is checked once in an isolate, and again after a refusal', async () => {
    const [bindings, db] = [isolate(), counter()];
    await expect(receiptStores(bindings, db)(1)?.get(OWNER, FILE, 0, 1)).rejects.toMatchObject(
      MISCONFIGURED,
    );
    await addSlotMeta(env.RECEIPTS_1, 'dev', 1);
    expect(db.fetches).toBe(1);
    expect(await receiptStores(bindings, db)(1)?.get(OWNER, FILE, 0, 1)).toBeNull();
    // The check is one more query of the request, and every request after it is spared it.
    expect(db.fetches).toBe(2);
    const later = counter();
    expect(await receiptStores(bindings, later)(1)?.get(OWNER, FILE, 0, 1)).toBeNull();
    expect(later.fetches).toBe(0);
    // Each slot is checked for itself.
    await expect(receiptStores(bindings, later)(2)?.get(OWNER, FILE, 0, 1)).rejects.toMatchObject(
      MISCONFIGURED,
    );
  });

  it('is not asked when the request has no query left', async () => {
    await addSlotMeta(env.RECEIPTS_1, 'dev', 1);
    const slot = receiptStores(isolate(), new CountingDb(d1Db(env.LEDGER), 0))(1);
    await expect(slot?.get(OWNER, FILE, 0, 1)).rejects.toMatchObject({ code: 'query_budget' });
  });
});
