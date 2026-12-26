import { alive, type CodesSettings } from './codes';
import { problemOf, type Problem } from './errors';

/**
 * Gives the sentence for a person whose recovery codes were never shown. The note stays until they put the
 * sentence away. As long as nobody can tell whose sign-up it was, it says nothing.
 *
 * @param settings The settings of the app.
 * @param account Who is signed in.
 * @param now The time.
 * @returns The sentence, or null when there is nothing to say to this person.
 */
export async function unseenCodes(
  settings: CodesSettings,
  account: string,
  now: number,
): Promise<Problem | null> {
  const { codesUnseen } = await settings.all();
  const all = alive(codesUnseen, now);
  if (all.length < codesUnseen.length)
    await settings.update((is) => ({ codesUnseen: alive(is.codesUnseen, now) }));
  const found = all.findLast((one) => one.account === account);
  return found === undefined ? null : problemOf(`codes_unseen_${found.by}`);
}
