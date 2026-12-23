import { toDbError } from '../db/errors';

/** A value a statement binds. */
export type Param = string | number | null | Uint8Array;

/** A statement and what it binds. */
export type Stmt = { sql: string; params: readonly Param[] };

/** The answer to one statement: its rows, the rows it changed, and what it cost. */
export type StmtResult = {
  rows: Record<string, unknown>[];
  changes: number;
  rowsRead: number;
  rowsWritten: number;
  /** The size of the database after the statement, in bytes, when D1 tells it. */
  sizeAfter?: number;
};

/** The database, as everything but its adapter sees it. */
export interface Db {
  /** Runs a statement and gives its rows. */
  all<T>(sql: string, ...params: Param[]): Promise<T[]>;
  /** Runs a statement and gives its first row, or null. */
  first<T>(sql: string, ...params: Param[]): Promise<T | null>;
  /** Runs a statement and gives its rows and what it cost. */
  run(sql: string, ...params: Param[]): Promise<StmtResult>;
  /** Runs statements in order in one transaction, all or nothing. */
  batch(stmts: readonly Stmt[]): Promise<StmtResult[]>;
}

/** What D1 says about one statement; the types promise every figure, but local D1 may leave some out. */
type D1Answer = { results: Record<string, unknown>[]; meta: Partial<D1Meta> };

/** Reads D1's answer. Without a figure from D1, rows returned and changes stand in. */
function resultOf({ results, meta }: D1Answer): StmtResult {
  const changes = meta.changes ?? 0;
  return {
    rows: results,
    changes,
    rowsRead: meta.rows_read ?? results.length,
    rowsWritten: meta.rows_written ?? changes,
    ...(meta.size_after === undefined ? {} : { sizeAfter: meta.size_after }),
  };
}

/** Runs a call to D1 and gives its failure as a DbError, one thrown while binding included. */
async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toDbError(error);
  }
}

/** The Db port over a D1 database. */
export function d1Db(database: D1Database): Db {
  const prepare = ({ sql, params }: Stmt): D1PreparedStatement =>
    database.prepare(sql).bind(...params);
  const run = (sql: string, params: readonly Param[]): Promise<StmtResult> =>
    guarded(async () => resultOf(await prepare({ sql, params }).all()));
  return {
    all: async <T>(sql: string, ...params: Param[]) => (await run(sql, params)).rows as T[],
    first: async <T>(sql: string, ...params: Param[]) =>
      ((await run(sql, params)).rows[0] ?? null) as T | null,
    run: (sql, ...params) => run(sql, params),
    batch: (stmts) =>
      guarded(async () =>
        (await database.batch(stmts.map(prepare))).map((r) => resultOf(r as D1Answer)),
      ),
  };
}
