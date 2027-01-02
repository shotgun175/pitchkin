import { parseWith, ResetSchema } from '@pitchkin/engine';
import { call } from './api';
import { problemIn, problemOf, type Problem } from './errors';

/**
 * Asks for an email with which the person can pick a new password. The server gives the same answer whether
 * the email is known or not, and so does this.
 *
 * @param email The email as it was typed.
 * @param locale The language of the email.
 * @param isOnline Whether there is a network.
 * @returns Null when the email is on its way if there is an account, or else what went wrong, and whether it
 *   is about what was typed.
 */
export async function askReset(
  email: string,
  locale: string,
  isOnline: boolean,
): Promise<{ problem: Problem; isField: boolean } | null> {
  const body = { email: email.trim(), locale };
  // The server's own rule, by which it would only say that something is wrong with the request.
  if (!parseWith(ResetSchema.entries.email, body.email).ok)
    return { problem: problemOf('bad_email'), isField: true };
  if (!isOnline) return { problem: problemOf('offline'), isField: false };
  const answer = await call('POST', '/api/auth/reset', body);
  return answer.ok ? null : { problem: problemIn(answer), isField: false };
}
