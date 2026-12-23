/** The codes of the faults that writes and syncs find in themselves, as the log shows them. */
export const INTERNAL_CODES = [
  /** A write was refused twice by a guard: others changed the group again and again. */
  'stale_guard',
  /** A write was refused twice by a key that exists, which no change of others explains for long. */
  'stale_unique',
  /** A write touched a group without a guard. */
  'unguarded_write',
  /** The Worker made a state that does not fit its op. */
  'state_misfit',
  /** The ops of a pull did not follow one another. */
  'pull_order',
] as const;

/** A fault of the Worker's own. It carries one of the fixed codes and nothing else. */
export class InternalError extends Error {
  readonly code: (typeof INTERNAL_CODES)[number];

  /** Creates the error. */
  constructor(code: (typeof INTERNAL_CODES)[number]) {
    super(code);
    this.name = 'InternalError';
    this.code = code;
  }
}
