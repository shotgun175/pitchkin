import { errorLine, type Logger } from './logger';
import { systemSend, UpstreamError, type Send } from './upstream';

/** The breached passwords whose SHA-1 starts with five hex characters. */
export interface PwnedRange {
  /** The list as text, or null when it cannot be had. */
  range(prefix: string): Promise<string | null>;
}

/** How long the service may take, in milliseconds. */
const TIMEOUT_MS = 3_000;
/** The most characters passed on; a padded list has less than half of them. */
const MAX_TEXT = 100_000;

/**
 * Have I Been Pwned's list. It learns five characters of a hash and this Worker's address, never who
 * asks. The padding hides from the network how long the list is.
 */
export function pwnedPasswords(log: Logger, send: Send = systemSend): PwnedRange {
  return {
    range: async (prefix) => {
      try {
        const answer = await send(`https://api.pwnedpasswords.com/range/${prefix}`, {
          // The service refuses a caller that does not name itself.
          headers: { 'Add-Padding': 'true', 'User-Agent': 'Pitchkin' },
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (answer.status === 200) return (await answer.text()).slice(0, MAX_TEXT);
      } catch {
        // The same as a refusal: the check is a help and keeps nobody out.
      }
      log.error(errorLine('', new UpstreamError('pwned_failed')));
      return null;
    },
  };
}
