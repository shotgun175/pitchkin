import type { SessionReply } from '@pitchkin/engine';
import { INVITE_LIFE, type SettingsStore, type UnseenCodes } from '../db/settings';
import { isLost, type Api, type Trouble } from './api';
import { problemOf, type Problem } from './errors';

/** The settings of the app, as far as the recovery codes need them. */
export type CodesSettings = Pick<SettingsStore, 'all' | 'update'>;

/** The lock of the tab that has recovery codes, from before it asks for them until the person is done with them. */
export const CODES_LOCK = 'pitchkin-codes';

const isSame = (one: UnseenCodes, other: UnseenCodes): boolean =>
  one.key === other.key && one.invite === other.invite;

/** Those whose invite can still be good. Nobody needs to hear of an older one, whoever it belonged to. */
const alive = (codesUnseen: UnseenCodes[], now: number): UnseenCodes[] =>
  codesUnseen.filter(({ at }) => now - at < INVITE_LIFE);

/**
 * Sends a sign-up, whose answer has the ten recovery codes, once. The phone notes before that they were
 * not seen yet, because an answer that is lost takes them with it. The note stays until the screen that
 * shows them is done, or until the server says that nothing was made. It throws when the phone cannot take
 * the note, and then nothing was sent.
 *
 * @param settings The settings of the app.
 * @param signup The note.
 * @param send Sends the sign-up.
 * @param isNone Says whether a refusal proves that nothing was made.
 */
export async function whileUnseen<T extends SessionReply>(
  settings: CodesSettings,
  signup: UnseenCodes,
  send: () => Promise<Api<T>>,
  isNone = (code: Trouble): boolean => !isLost(code),
): Promise<Api<T>> {
  let wasThere = false;
  await settings.update(({ codesUnseen }) => {
    const all = alive(codesUnseen, signup.at);
    wasThere = all.some((one) => isSame(one, signup));
    return { codesUnseen: wasThere ? all : [...all, signup] };
  });
  const takeBack = async (): Promise<void> => {
    // An earlier one may have made an account, and what is said of this one does not change that. With a
    // note left there the person reads one sentence too many, which harms nobody.
    if (wasThere) return;
    await settings
      .update(({ codesUnseen }) => ({
        codesUnseen: codesUnseen.filter((one) => !isSame(one, signup)),
      }))
      .catch(() => undefined);
  };
  let answer: Api<T>;
  try {
    answer = await send();
  } catch (error) {
    await takeBack();
    throw error;
  }
  if (answer.ok) await foundOwner(() => settings, signup.key, answer.body);
  else if (isNone(answer.code)) await takeBack();
  return answer;
}

/**
 * Says how the person came by an account that an earlier sign-up of this phone may have made with an
 * invite, though its answer was lost; null when there was none, or when the phone does not know.
 */
export async function earlierBy(
  settings: () => CodesSettings,
  invite: string,
): Promise<UnseenCodes['by'] | null> {
  try {
    const { codesUnseen } = await settings().all();
    return codesUnseen.findLast((one) => one.invite === invite)?.by ?? null;
  } catch {
    return null;
  }
}

/**
 * Notes whose a sign-up was, as soon as somebody came in with what it gave them. Until then nobody can tell
 * a person who made an account here from the next one on this phone.
 *
 * @param settings Gives the settings of now.
 * @param key The id of the passkey, or that of the login.
 * @param reply What the server said when they came in with it. Whatever is in it, this never throws.
 */
export async function foundOwner(
  settings: () => CodesSettings,
  key: string,
  reply: SessionReply,
): Promise<void> {
  try {
    const account = reply.account.id;
    await settings().update(({ codesUnseen }) => ({
      codesUnseen: codesUnseen.map((one) => (one.key === key ? { ...one, account } : one)),
    }));
  } catch {
    // The person is in all the same. The note stays as it was, and says nothing.
  }
}

/** Forgets a sign-up whose codes the person has seen, with whatever was tried before with its invite. */
export const codesSeen = (
  settings: CodesSettings,
  { by, invite }: Pick<UnseenCodes, 'by' | 'invite'>,
): Promise<void> =>
  settings.update(({ codesUnseen }) => ({
    codesUnseen: codesUnseen.filter((one) => one.by !== by || one.invite !== invite),
  }));

/**
 * Gives the sentence for a person whose recovery codes were never shown, once. As long as nobody can tell
 * whose sign-up it was, it says nothing and keeps the note.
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
  let found: UnseenCodes | undefined;
  // In one step, so that two tabs do not both say it.
  await settings.update(({ codesUnseen }) => {
    const all = alive(codesUnseen, now);
    found = all.findLast((one) => one.account === account);
    return { codesUnseen: all.filter((one) => one.account !== account) };
  });
  return found === undefined ? null : problemOf(`codes_unseen_${found.by}`);
}
