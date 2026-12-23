import type { InternalCode } from '../ports/logger';

/** A fault of the Worker's own. It carries one of the logger's fixed codes and nothing else. */
export class InternalError extends Error {
  readonly code: InternalCode;

  /** Creates the error. */
  constructor(code: InternalCode) {
    super(code);
    this.name = 'InternalError';
    this.code = code;
  }
}
