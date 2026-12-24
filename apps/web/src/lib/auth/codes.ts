import type { SettingsStore, UnseenCodes } from '../db/settings';
import { isLost, type Api } from './api';
import { problemOf, type Problem } from './errors';

/** The settings of the app, as far as the recovery codes need them. */
export type CodesSettings = Pick<SettingsStore, 'all' | 'update'>;

const isSame = (one: UnseenCodes, other: UnseenCodes): boolean =>
  one.by === other.by && one.invite === other.invite;

/**
 * Sends a sign-up, whose answer has the ten recovery codes, once. The phone notes before that they were
 * not seen yet, because an answer that is lost takes them with it. The note stays until the screen that
 * shows them is done, or until the server says that nothing was made. It throws when the phone cannot take
 * the note, and then nothing was sent.
 */
export async function whileUnseen<T>(
  settings: CodesSettings,
  signup: UnseenCodes,
  send: () => Promise<Api<T>>,
): Promise<Api<T>> {
  let wasThere = false;
  await settings.update(({ codesUnseen }) => {
    wasThere = codesUnseen.some((one) => isSame(one, signup));
    return { codesUnseen: wasThere ? codesUnseen : [...codesUnseen, signup] };
  });
  const answer = await send();
  // An earlier one may have made an account, and what is said of this one does not change that.
  if (!answer.ok && !isLost(answer.code) && !wasThere)
    // With the note left there the person reads one sentence too many, which harms nobody.
    await codesSeen(settings, signup).catch(() => undefined);
  return answer;
}

/** Takes the note back, as when the person has seen the codes. */
export const codesSeen = (settings: CodesSettings, signup: UnseenCodes): Promise<void> =>
  settings.update(({ codesUnseen }) => ({
    codesUnseen: codesUnseen.filter((one) => !isSame(one, signup)),
  }));

/**
 * Gives the sentence for a person whose recovery codes were never shown, once.
 *
 * @param settings The settings of the app.
 * @param by How the person came in.
 * @returns The sentence, or null when there is nothing to say.
 */
export async function unseenCodes(
  settings: CodesSettings,
  by: 'passkey' | 'password',
): Promise<Problem | null> {
  let isUnseen = false;
  // In one step, so that two tabs do not both say it.
  await settings.update(({ codesUnseen }) => {
    isUnseen = codesUnseen.length > 0;
    return { codesUnseen: [] };
  });
  return isUnseen ? problemOf(`codes_unseen_${by}`) : null;
}
