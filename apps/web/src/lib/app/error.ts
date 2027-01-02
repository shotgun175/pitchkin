/** Thrown when the app cannot take a change; the message is a code, never what was typed. */
export class AppError extends Error {
  /** Creates the error. */
  constructor(code: 'not_ready' | 'guest' | 'identity' | 'busy' | 'signing_out') {
    super(code);
    this.name = 'AppError';
  }
}
