import { expect, it } from 'vitest';
import inventory from '../../../../../inventory.json';
import texts from '../../../src/lib/i18n/messages/en.json';

/** The numbers of days that a text names. */
const daysIn = (text: string): string[] =>
  [...text.matchAll(/(\d+) days/g)].map(([, days]) => days ?? '');

// A page that promises other times than the ones that hold would be wrong without anybody noticing.
it('says of the backups and the history what the inventory says', () => {
  const copies = daysIn(texts['privacy.copies'].message);
  expect(copies).toHaveLength(2);
  // There it says "the daily encrypted export (28 days) and the owner's encrypted copies (35 days at most)".
  for (const days of copies) expect(inventory.$comment).toContain(` (${days} days`);
  expect(daysIn(texts['privacy.account'].message)).toEqual(
    daysIn(inventory.ledger.account_events.kind.kept),
  );
});
