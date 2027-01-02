import { vi } from 'vitest';
import { Usage } from '../../src/mw/usage';
import type { Db, Stmt } from '../../src/ports/db';
import type { ErrorLine, Logger, RequestLine, RunLine } from '../../src/ports/logger';
import type { RateLimit } from '../../src/ports/rate-limit';

/** A Db that passes every call on and keeps what was asked, one entry for each call to the database. */
export function recordingDb(inner: Db): Db & { readonly calls: Stmt[][] } {
  const calls: Stmt[][] = [];
  const one = (sql: string, params: Stmt['params']): void => {
    calls.push([{ sql, params }]);
  };
  return {
    calls,
    all: (sql, ...params) => (one(sql, params), inner.all(sql, ...params)),
    first: (sql, ...params) => (one(sql, params), inner.first(sql, ...params)),
    run: (sql, ...params) => (one(sql, params), inner.run(sql, ...params)),
    batch: (stmts) => (calls.push([...stmts]), inner.batch(stmts)),
  };
}

/** Counts that no request stores, so that a test finds all of them here and nothing of them in the ledger. */
export const keepingUsage = (): Usage =>
  Object.assign(new Usage(), { flushDue: () => false as const });

/** A logger that keeps its lines. */
export function memoryLogger(): Logger & {
  readonly requests: RequestLine[];
  readonly runs: RunLine[];
  readonly errors: ErrorLine[];
} {
  const [requests, runs, errors]: [RequestLine[], RunLine[], ErrorLine[]] = [[], [], []];
  return {
    requests,
    runs,
    errors,
    request: (line) => void requests.push(line),
    run: (line) => void runs.push(line),
    error: (line) => void errors.push(line),
  };
}

/** A rate limit that gives one answer and keeps who asked. */
export function fakeRateLimit(allowed: boolean): RateLimit & { readonly asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    allow: (group, ip) => {
      asked.push([group, ip]);
      return Promise.resolve(allowed);
    },
  };
}

/** Silences the console and gives back the lines printed until the test ends. */
export function consoleLines(): unknown[][] {
  const lines: unknown[][] = [];
  for (const method of [
    ...(['log', 'info', 'warn', 'error', 'debug'] as const),
    ...(['dir', 'dirxml', 'table', 'trace', 'group', 'groupCollapsed'] as const),
  ])
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => void lines.push(parts));
  return lines;
}
