import type { InternalCode } from '../ports/logger';

/** What went wrong in the database: a guard or a key refused a write, a limit was met, or anything else. */
export type DbErrorKind = 'guard' | 'unique' | 'quota' | 'limit' | 'other';

/** A failure of the database or of a call to it. It carries a fixed code and nothing of D1's message. */
export class DbError extends Error {
  readonly kind: DbErrorKind;
  /** The stable code, which logs and a job's last error may show. */
  readonly code: InternalCode;

  /** Creates the error; without a code of its own it takes that of its kind. */
  constructor(kind: DbErrorKind, code: InternalCode = `db_${kind}`) {
    super(code);
    this.name = 'DbError';
    this.kind = kind;
    this.code = code;
  }
}

/** The kind that a message of D1 stands for. */
function kindOf(message: string): DbErrorKind {
  if (message.includes('CHECK constraint failed')) return 'guard';
  if (message.includes('UNIQUE constraint failed')) return 'unique';
  if (/\bdaily\b/i.test(message) && /\blimits?\b/i.test(message)) return 'quota';
  return 'other';
}

/**
 * Turns whatever a call to D1 threw into a DbError. The message is read here and dropped, because it
 * can quote the statement.
 */
export function toDbError(error: unknown): DbError {
  if (error instanceof DbError) return error;
  return new DbError(kindOf(error instanceof Error ? error.message : ''));
}
