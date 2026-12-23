/** Codes of the engine's own failures: a caller broke the engine's contract. Bad input gets issues instead. */
export type EngineErrorCode =
  | 'bad_id'
  | 'bad_shares'
  | 'no_seats'
  | 'overflow'
  | 'wrong_group'
  | 'undo_chain'
  | 'not_undoable'
  | 'schema_version'
  | 'schema_too_new';

/** Thrown when a caller breaks the engine's contract; the message is the code, never input text. */
export class EngineError extends Error {
  /** The stable code. */
  readonly code: EngineErrorCode;

  /** Creates the error for one code. */
  constructor(code: EngineErrorCode) {
    super(code);
    this.name = 'EngineError';
    this.code = code;
  }
}
