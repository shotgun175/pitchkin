import { MAX_QUERIES } from '../budgets';
import type { Db, Param, Stmt, StmtResult } from '../ports/db';
import { DbError } from './errors';

/** The most parameters D1 binds to one statement. */
const MAX_PARAMS = 100;
/** The most bytes of SQL in one statement. */
const MAX_STATEMENT_BYTES = 100_000;
/** The most bytes of one bound text or blob. */
const MAX_VALUE_BYTES = 2_000_000;

/** What the calls of one request or one run cost so far; the size is the last one D1 told. */
export type DbUsage = { queries: number; rowsRead: number; rowsWritten: number; sizeAfter: number };

/** Says whether a text takes more than max bytes; a UTF-16 unit takes 1 to 3, so few need encoding. */
function longerThan(text: string, max: number): boolean {
  if (text.length > max) return true;
  return text.length * 3 > max && new TextEncoder().encode(text).byteLength > max;
}

/** Says whether a bound value is larger than D1 takes. */
function tooLarge(param: Param): boolean {
  if (typeof param === 'string') return longerThan(param, MAX_VALUE_BYTES);
  return param instanceof Uint8Array && param.byteLength > MAX_VALUE_BYTES;
}

/** Throws for a statement that D1 would refuse; local D1 runs some of them, so tests would not see it. */
function check({ sql, params }: Stmt): void {
  if (params.length > MAX_PARAMS) throw new DbError('limit', 'params');
  if (longerThan(sql, MAX_STATEMENT_BYTES)) throw new DbError('limit', 'statement');
  if (params.some(tooLarge)) throw new DbError('limit', 'value');
}

/**
 * The database of one request or one dispatcher run. It adds up what every call costs, and refuses a
 * call that would pass the number of queries or one of D1's limits before any of it runs.
 */
export class CountingDb implements Db {
  readonly usage: DbUsage = { queries: 0, rowsRead: 0, rowsWritten: 0, sizeAfter: 0 };
  readonly #inner: Db;
  readonly #maxQueries: number;
  #fetches = 0;
  #held = 0;

  /** Wraps a database for one request. */
  constructor(inner: Db, maxQueries: number = MAX_QUERIES) {
    this.#inner = inner;
    this.#maxQueries = maxQueries;
  }

  /** How many more queries this request may make. */
  get left(): number {
    return this.#maxQueries - this.usage.queries - this.#fetches - this.#held;
  }

  /** The calls to other services so far. */
  get fetches(): number {
    return this.#fetches;
  }

  /** Counts calls to other services, which share the limit, before they are made. */
  takeFetch(n = 1): void {
    if (n > this.left) throw new DbError('limit', 'query_budget');
    this.#fetches += n;
  }

  /** Keeps some queries back for what must still happen after the work at hand. */
  hold(n: number): void {
    this.#held = n;
  }

  async all<T>(sql: string, ...params: Param[]): Promise<T[]> {
    return (await this.run(sql, ...params)).rows as T[];
  }

  async first<T>(sql: string, ...params: Param[]): Promise<T | null> {
    return ((await this.run(sql, ...params)).rows[0] ?? null) as T | null;
  }

  async run(sql: string, ...params: Param[]): Promise<StmtResult> {
    this.#take([{ sql, params }]);
    const result = await this.#inner.run(sql, ...params);
    this.#add(result);
    return result;
  }

  async batch(stmts: readonly Stmt[]): Promise<StmtResult[]> {
    // D1 refuses a batch of nothing.
    if (stmts.length === 0) return [];
    this.#take(stmts);
    const results = await this.#inner.batch(stmts);
    results.forEach((result) => this.#add(result));
    return results;
  }

  /** Checks a call and counts its statements, before it runs: calls side by side share the limit. */
  #take(stmts: readonly Stmt[]): void {
    stmts.forEach(check);
    if (stmts.length > this.left) throw new DbError('limit', 'query_budget');
    this.usage.queries += stmts.length;
  }

  /** Adds what one statement cost. */
  #add({ rowsRead, rowsWritten, sizeAfter }: StmtResult): void {
    this.usage.rowsRead += rowsRead;
    this.usage.rowsWritten += rowsWritten;
    if (sizeAfter !== undefined) this.usage.sizeAfter = sizeAfter;
  }
}
