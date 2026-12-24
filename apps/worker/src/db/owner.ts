import { OWNER_STATEMENTS } from '@pitchkin/db';
import type { Deps } from '../deps';
import type { Param, Stmt, StmtResult } from '../ports/db';
import { CountingDb } from './counting';
import { DbError } from './errors';

/**
 * The database of one route of the owner. It runs the statements that the route names and refuses any
 * other, wherever its text comes from. What it runs counts in the database of the request.
 */
export class OwnerDb extends CountingDb {
  readonly #request: CountingDb;
  readonly #texts: ReadonlySet<string>;

  /** Wraps the database of a request for a route that names these statements. */
  constructor(request: CountingDb, names: readonly string[]) {
    super(request);
    this.#request = request;
    this.#texts = new Set(names.flatMap((name) => OWNER_STATEMENTS[name]?.sql ?? []));
  }

  override get left(): number {
    return this.#request.left;
  }

  override takeFetch(n = 1): void {
    this.#request.takeFetch(n);
  }

  override hold(n: number): void {
    this.#request.hold(n);
  }

  override async run(sql: string, ...params: Param[]): Promise<StmtResult> {
    this.#check(sql);
    return super.run(sql, ...params);
  }

  override async batch(stmts: readonly Stmt[]): Promise<StmtResult[]> {
    for (const { sql } of stmts) this.#check(sql);
    return super.batch(stmts);
  }

  /** Throws for a statement that the route does not name. */
  #check(sql: string): void {
    if (!this.#texts.has(sql)) throw new DbError('other', 'owner_statement');
  }
}

/** What a handler of the owner works with: the statements that its route names, and no receipts. */
export const ownerDeps = (deps: Deps, names: readonly string[]): Deps => ({
  ...deps,
  db: new OwnerDb(deps.db, names),
  blobs: () => null,
});
