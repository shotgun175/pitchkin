import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { BUDGETS, D1_CALIBRATION, MAX_QUERIES } from '../../src/budgets';
import { CountingDb } from '../../src/db/counting';
import { DbError, toDbError } from '../../src/db/errors';
import { d1Db, type Db, type Param, type Stmt } from '../../src/ports/db';
import { dumpAll, EVERY_TABLE, ledger } from '../helpers/db';
import { recordingDb } from '../helpers/fakes';

const ADD = 'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, 0, 1, 0)';
const COUNT = 'SELECT count(*) AS n FROM counters WHERE bucket = ?1';
const REFUSE = 'INSERT INTO batch_guard (ok) VALUES (0)';

/** A counted ledger and the calls that got past it. */
function counted(max?: number): { db: CountingDb; calls: Stmt[][] } {
  const inner = recordingDb(ledger());
  return { db: new CountingDb(inner, max), calls: inner.calls };
}

/** The error a promise is refused with. */
async function refusal(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => 'no error',
    (error: unknown) => error,
  );
}

/** Its kind and code, when it is a DbError. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  const error = await refusal(promise);
  return error instanceof DbError ? [error.kind, error.code] : error;
}

/** Whether a counter row exists. */
async function exists(bucket: string): Promise<boolean> {
  return (await ledger().first<{ n: number }>(COUNT, bucket))?.n === 1;
}

describe('CountingDb', () => {
  it('reads and writes through the port, and counts what each call cost', async () => {
    const { db } = counted();
    const run = await db.run(ADD, 'plain');
    expect(run).toMatchObject({ rows: [], changes: 1 });
    expect(await db.all('SELECT bucket, n FROM counters WHERE bucket = ?1', 'plain')).toEqual([
      { bucket: 'plain', n: 1 },
    ]);
    expect(await db.first(COUNT, 'plain')).toEqual({ n: 1 });
    expect(await db.first('SELECT n FROM counters WHERE bucket = ?1', 'nobody')).toBeNull();
    const results = await db.batch([
      { sql: ADD, params: ['plain-2'] },
      { sql: COUNT, params: ['plain-2'] },
    ]);
    expect(results.map(({ rows, changes }) => [rows, changes])).toEqual([
      [[], 1],
      [[{ n: 1 }], 0],
    ]);
    // Six statements: the two of the batch count one by one.
    expect(db.usage.queries).toBe(6);
    // Three reads found their row and one found none.
    expect(db.usage.rowsRead).toBe(3);
    // A row and its key are two writes each.
    expect(db.usage.rowsWritten).toBe(4);
    expect(db.usage.sizeAfter).toBeGreaterThan(0);
  });

  it.each<[string, string, Param[], string]>([
    ['101 parameters', 'SELECT 1', Array.from({ length: 101 }, () => 1), 'params'],
    ['100,001 bytes of SQL', 'x'.repeat(100_001), [], 'statement'],
    ['SQL whose bytes are more than its characters', '\u{e9}'.repeat(50_001), [], 'statement'],
    ['a text of 2,000,001 bytes', 'SELECT ?1', ['x'.repeat(2_000_001)], 'value'],
    [
      'a text of 1,000,001 letters of two bytes',
      'SELECT ?1',
      ['\u{e9}'.repeat(1_000_001)],
      'value',
    ],
    [
      'a text of 700,000 letters of three bytes',
      'SELECT ?1',
      ['\u{20ac}'.repeat(700_000)],
      'value',
    ],
    ['a blob of 2,000,001 bytes', 'SELECT ?1', [new Uint8Array(2_000_001)], 'value'],
  ])('refuses %s and runs nothing', async (_name, sql, params, code) => {
    const { db, calls } = counted();
    for (const call of [
      (): Promise<unknown> => db.all(sql, ...params),
      (): Promise<unknown> => db.first(sql, ...params),
      (): Promise<unknown> => db.run(sql, ...params),
      (): Promise<unknown> =>
        db.batch([
          { sql: ADD, params: ['never'] },
          { sql, params },
        ]),
    ])
      expect(await failure(call())).toEqual(['limit', code]);
    expect(calls).toEqual([]);
    expect(db.usage.queries).toBe(0);
    expect(await exists('never')).toBe(false);
  });

  it('takes a statement at each limit', async () => {
    const { db } = counted();
    const sql = 'SELECT 1 AS one'.padEnd(100_000);
    expect(sql).toHaveLength(100_000);
    expect(await db.first(sql)).toEqual({ one: 1 });
    // As many letters of two bytes as fit.
    const value = '\u{e9}'.repeat(1_000_000);
    expect(await db.first('SELECT length(?1) AS n', value)).toEqual({ n: 1_000_000 });
    // D1 itself takes a hundred; the port passes them on.
    const hundred = Array.from({ length: 100 }, (_, i) => i);
    const fake = recordingDb(emptyDb());
    await new CountingDb(fake).all('SELECT 1', ...hundred);
    expect(fake.calls[0]?.[0]?.params).toHaveLength(100);
  });

  it('refuses the 46th query of a request', async () => {
    expect(MAX_QUERIES).toBe(45);
    const { db, calls } = counted();
    for (let i = 0; i < 45; i += 1) await db.first('SELECT 1 AS one');
    expect(await failure(db.run(ADD, 'late'))).toEqual(['limit', 'query_budget']);
    expect(await failure(db.batch([{ sql: ADD, params: ['late'] }]))).toEqual([
      'limit',
      'query_budget',
    ]);
    expect(calls).toHaveLength(45);
    expect(db.usage.queries).toBe(45);
    expect(await exists('late')).toBe(false);
  });

  it('counts calls to other services with the queries, and keeps some back when asked', async () => {
    const { db, calls } = counted();
    db.takeFetch(4);
    db.hold(40);
    expect([db.left, db.fetches]).toEqual([1, 4]);
    expect(() => db.takeFetch(2)).toThrow('query_budget');
    await db.first('SELECT 1 AS one');
    expect(await failure(db.run(ADD, 'late'))).toEqual(['limit', 'query_budget']);
    expect(calls).toHaveLength(1);
    db.hold(0);
    expect([db.left, db.fetches, db.usage.queries]).toEqual([40, 4, 1]);
  });

  it('refuses a batch that would pass the limit part way, and writes none of it', async () => {
    const { db, calls } = counted();
    for (let i = 0; i < 43; i += 1) await db.first('SELECT 1 AS one');
    const three = ['part-1', 'part-2', 'part-3'].map((bucket) => ({ sql: ADD, params: [bucket] }));
    expect(await failure(db.batch(three))).toEqual(['limit', 'query_budget']);
    expect(calls).toHaveLength(43);
    expect(await exists('part-1')).toBe(false);
    // Two still fit.
    await db.batch(three.slice(0, 2));
    expect(db.usage.queries).toBe(45);
    expect(await exists('part-2')).toBe(true);
  });

  it('counts a call before it is answered, so calls side by side cannot pass the limit', async () => {
    const { db } = counted(2);
    const calls = [1, 2, 3].map(() => failure(db.first('SELECT 1 AS one')));
    expect(await Promise.all(calls)).toEqual(['no error', 'no error', ['limit', 'query_budget']]);
  });

  it('counts a query that failed', async () => {
    const { db } = counted();
    await refusal(db.run(REFUSE));
    expect(db.usage.queries).toBe(1);
  });

  it('runs nothing for an empty batch', async () => {
    const { db, calls } = counted();
    expect(await db.batch([])).toEqual([]);
    expect([calls.length, db.usage.queries]).toEqual([0, 0]);
  });

  it('rolls a batch back when a guard fails or a key is taken, and says which', async () => {
    const { db } = counted();
    const add = (bucket: string): Stmt => ({ sql: ADD, params: [bucket] });
    expect(await failure(db.batch([add('g-1'), { sql: REFUSE, params: [] }]))).toEqual([
      'guard',
      'db_guard',
    ]);
    expect(await failure(db.batch([add('u-1'), add('u-2'), add('u-1')]))).toEqual([
      'unique',
      'db_unique',
    ]);
    for (const bucket of ['g-1', 'u-1', 'u-2']) expect(await exists(bucket), bucket).toBe(false);
    expect((await dumpAll()).batch_guard).toEqual([]);
  });
});

/** A Db that answers every statement with nothing. */
function emptyDb(): Db {
  const nothing = { rows: [], changes: 0, rowsRead: 0, rowsWritten: 0 };
  return {
    all: () => Promise.resolve([]),
    first: () => Promise.resolve(null),
    run: () => Promise.resolve(nothing),
    batch: (stmts) => Promise.resolve(stmts.map(() => nothing)),
  };
}

/** A D1 database whose every statement answers two rows, three changes and the meta given. */
function d1Answering(meta: object): D1Database {
  const answer = { success: true, results: [{ a: 1 }, { a: 2 }], meta: { changes: 3, ...meta } };
  const statement = { bind: () => statement, all: () => Promise.resolve(answer) };
  return {
    prepare: () => statement,
    batch: (list: unknown[]) => Promise.resolve(list.map(() => answer)),
  } as unknown as D1Database;
}

describe('d1Db', () => {
  it('counts what D1 reports, and keeps the last size of the database', async () => {
    const db = new CountingDb(d1Db(d1Answering({ rows_read: 7, rows_written: 5, size_after: 9 })));
    await db.run('SELECT 1');
    await db.batch([
      { sql: 'SELECT 1', params: [] },
      { sql: 'SELECT 1', params: [] },
    ]);
    expect(db.usage).toEqual({ queries: 3, rowsRead: 21, rowsWritten: 15, sizeAfter: 9 });
  });

  it('counts the rows returned and the changes when D1 reports neither figure', async () => {
    const db = new CountingDb(d1Db(d1Answering({})));
    await db.all('SELECT 1');
    await db.first('SELECT 1');
    expect(db.usage).toEqual({ queries: 2, rowsRead: 4, rowsWritten: 6, sizeAfter: 0 });
  });

  it('binds a part of a buffer as that part, and null', async () => {
    const part = new Uint8Array([1, 2, 3, 4]).subarray(1, 3);
    expect(await d1Db(env.LEDGER).first('SELECT hex(?1) AS h, ?2 AS n', part, null)).toEqual({
      h: '0203',
      n: null,
    });
  });

  it('turns every failure of D1 into a DbError, thrown errors of a statement included', async () => {
    const db = ledger();
    for (const call of [
      (): Promise<unknown> => db.all('SELECT nothing FROM nowhere'),
      (): Promise<unknown> => db.first('SELECT nothing FROM nowhere'),
      (): Promise<unknown> => db.run('SELECT nothing FROM nowhere'),
      (): Promise<unknown> => db.batch([{ sql: 'SELECT nothing FROM nowhere', params: [] }]),
      (): Promise<unknown> => db.run('SELECT ?1', undefined as unknown as null),
    ])
      expect(await failure(call())).toEqual(['other', 'db_other']);
  });
});

describe('toDbError', () => {
  it.each([
    ['D1_ERROR: CHECK constraint failed: ok = 1: SQLITE_CONSTRAINT', 'guard'],
    ['D1_ERROR: UNIQUE constraint failed: ops.group_id, ops.seq: SQLITE_CONSTRAINT', 'unique'],
    ['D1_ERROR: D1 has exceeded its daily row read limit', 'quota'],
    ['D1_ERROR: Your account has exceeded the free tier daily rows written limit.', 'quota'],
    ['D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT', 'other'],
    ['D1_ERROR: D1 DB is overloaded. Too many requests queued.', 'other'],
    ['D1_ERROR: no such table: daily', 'other'],
  ])('maps %s to %s', (message, kind) => {
    expect(toDbError(new Error(message))).toMatchObject({ kind, code: `db_${kind}` });
  });

  it('keeps nothing of the message, the stack or the cause', () => {
    const original = new Error('D1_ERROR: near "SENTINEL": syntax error');
    const error = toDbError(original);
    const everything = [error.name, error.message, error.stack, String(error)].join('\n');
    expect(everything).not.toContain('SENTINEL');
    expect(error.cause).toBeUndefined();
    expect(error.name).toBe('DbError');
    expect(toDbError('text')).toMatchObject({ kind: 'other' });
    // One that is already a DbError stays what it is.
    expect(toDbError(error)).toBe(error);
  });
});

describe('the budget table', () => {
  it('holds for every scenario whole figures within the limit of a request', () => {
    expect(D1_CALIBRATION).toEqual({ read: 1, written: 1 });
    const rows = Object.entries(BUDGETS);
    expect(rows.length).toBeGreaterThan(0);
    for (const [key, { queries, read, written }] of rows) {
      expect(key).toMatch(/^((GET|POST|PUT|DELETE) \/api\/[a-z:/-]+|job [a-z_:]+)#[a-z0-9-]+$/);
      for (const figure of [queries, read, written])
        expect(Number.isSafeInteger(figure) && figure >= 0, key).toBe(true);
      expect(queries, key).toBeLessThanOrEqual(MAX_QUERIES);
    }
  });
});

describe('dumpAll', () => {
  it('names every table of the ledger and reads it with its own statement', async () => {
    const tables = await env.LEDGER.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> 'd1_migrations'",
    ).all<{ name: string }>();
    expect(EVERY_TABLE.map(([table]) => table).sort()).toEqual(
      tables.results.map(({ name }) => name).sort(),
    );
    for (const [table, sql] of EVERY_TABLE) expect(sql.endsWith(` FROM ${table}`)).toBe(true);
    const dump = await dumpAll();
    expect(Object.keys(dump)).toHaveLength(EVERY_TABLE.length);
    expect(dump.meta).toContainEqual({ key: 'environment', value: 'dev' });
  });
});
