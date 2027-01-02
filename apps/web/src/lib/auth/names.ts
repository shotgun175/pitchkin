import { parseWith, PasskeyVerifySchema, SignupSchema } from '@pitchkin/engine';

/**
 * Says whether the server would take a name for an account. It is asked before anything is made that
 * cannot be taken back, by the rule of the server itself.
 */
export const isName = (name: string): boolean =>
  parseWith(SignupSchema.entries.displayName, name).ok;

/** Says whether the server would take the name of a passkey. */
export const isLabel = (label: string): boolean =>
  parseWith(PasskeyVerifySchema.entries.label.wrapped, label).ok;
