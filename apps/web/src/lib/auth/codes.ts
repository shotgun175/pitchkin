import type { SettingsStore } from '../db/settings';
import { isLost, type Api } from './api';
import { problemOf, type Problem } from './errors';

/** The settings of the app, as far as the recovery codes need them. */
export type CodesSettings = Pick<SettingsStore, 'all' | 'set' | 'update'>;

/**
 * Sends a sign-up, whose answer has the ten recovery codes, once. The phone notes before that they were
 * not seen yet, because an answer that is lost takes them with it. The note stays until the screen that
 * shows them is done, or until the server says that nothing was made. It throws when the phone cannot take
 * the note, and then nothing was sent.
 */
export async function whileUnseen<T>(
  settings: CodesSettings,
  send: () => Promise<Api<T>>,
): Promise<Api<T>> {
  // An earlier sign-up may have made an account, and what is said of this one does not change that.
  const { codesUnseen } = await settings.all();
  await settings.set({ codesUnseen: true });
  const answer = await send();
  if (!answer.ok && !isLost(answer.code) && !codesUnseen)
    // With the note left there the person reads one sentence too many, which harms nobody.
    await settings.set({ codesUnseen: false }).catch(() => undefined);
  return answer;
}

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
  await settings.update((now) => {
    isUnseen = now.codesUnseen;
    return isUnseen ? { codesUnseen: false } : {};
  });
  return isUnseen ? problemOf(`codes_unseen_${by}`) : null;
}
