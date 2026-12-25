import { withoutTurns } from '../i18n/format';
import { i18n, t } from '../i18n/index.svelte';
import { formatDayOf } from '../i18n/intl';

/** The name of the file with the codes. It does not say whose they are. */
export const CODES_FILE = 'pitchkin-recovery-codes.txt';

/**
 * Writes what the person keeps of their recovery codes, in a file or wherever they paste it. Each code
 * stands alone on its line, as the field for one takes it, and there is no other secret in it.
 *
 * @param name The name of the account.
 * @param codes The codes, as the server gave them.
 * @param origin Where the app is, which is where they work.
 * @param at When they were made.
 */
export const codesText = (
  name: string,
  codes: readonly string[],
  origin: string,
  at: number,
): string =>
  [
    // A name put in as { raw } would bring two signs that nobody sees into the file.
    t('codes.file.title', { name: withoutTurns(name) }),
    origin,
    t('codes.file.made', { day: formatDayOf(at, i18n.region) }),
    '',
    ...codes,
    '',
    t('codes.file.use'),
    '',
  ].join('\n');
