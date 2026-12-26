import type { SessionReply } from '@pitchkin/engine';
import { INVITE_LIFE, type SettingsStore, type UnseenCodes } from '../db/settings';
import { isLost, type Api, type Trouble } from './api';
import { problemOf, type Problem } from './errors';

/** The settings of the app, as far as the recovery codes need them. */
export type CodesSettings = Pick<SettingsStore, 'all' | 'update'>;

/** The lock of the tab that has recovery codes, from before it asks for them until the person is done with them. */
export const CODES_LOCK = 'pitchkin-codes';

/** What is noted when more than one request, or another kind than a sign-up, may bring somebody here. */
const UNCLEAR = '';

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
  let askedBefore: string | null = null;
  await settings.update(({ codesUnseen, codesAsked }) => {
    const all = alive(codesUnseen, signup.at);
    wasThere = all.some((one) => isSame(one, signup));
    askedBefore = codesAsked;
    // With another one open nobody can tell which of the two brings somebody here.
    const isClear =
      codesAsked === null ||
      codesAsked === signup.key ||
      all.some((one) => one.key === codesAsked && one.invite === signup.invite);
    return {
      codesUnseen: wasThere ? all : [...all, signup],
      codesAsked: isClear ? signup.key : UNCLEAR,
    };
  });
  /** Whoever comes now came by what was open before this one. */
  const isNotIt = (): Promise<void> =>
    settings.update(() => ({ codesAsked: askedBefore })).catch(() => undefined);
  const takeBack = async (): Promise<void> => {
    await isNotIt();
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
  // The phone was signed in already when this one reached the server.
  else if (answer.code === 'already_signed_in') await isNotIt();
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
    await settings().update(({ codesUnseen, codesAsked }) => ({
      codesUnseen: codesUnseen.map((one) => (one.key === key ? { ...one, account } : one)),
      codesAsked: codesAsked === key ? null : codesAsked,
    }));
  } catch {
    // The person is in all the same. The note stays as it was, and says nothing.
  }
}

/**
 * Takes note that a request leaves which can bring somebody here and is no sign-up. As long as its answer
 * is open, an account that turns up says nothing of an earlier sign-up. It never throws.
 *
 * @param settings Gives the settings of now.
 * @returns Takes the note back, for a request that brought nobody.
 */
export async function otherAsks(settings: () => CodesSettings): Promise<() => Promise<void>> {
  let before: string | null = null;
  const put = (make: (asked: string | null) => string | null): Promise<void> =>
    settings()
      .update(({ codesAsked }) => ({ codesAsked: make(codesAsked) }))
      .catch(() => undefined);
  await put((asked) => {
    before = asked;
    return UNCLEAR;
  });
  return () => put(() => before);
}

/**
 * Does what is to be done once it is known who is here. When a phone that had no account has one now, and
 * the only request that can have brought it is a sign-up whose answer was lost, then the note of that
 * sign-up is theirs.
 *
 * @param settings Gives the settings of now.
 * @param who The account that the phone knew before, and the one that it knows now.
 * @returns Whether there is something to tell them.
 */
export async function claimCodes(
  settings: () => CodesSettings,
  { had, has }: { had: string | null; has: string | null },
): Promise<boolean> {
  let isTheirs = false;
  try {
    if ((await settings().all()).codesAsked === null) return false;
    await settings().update(({ codesUnseen, codesAsked }) => {
      // The tab that saw them come has not written it down yet.
      if (had !== null && has !== null && codesAsked !== UNCLEAR) return {};
      const isIt = (one: UnseenCodes): boolean =>
        has !== null && one.account === null && one.key === codesAsked;
      isTheirs = codesUnseen.some(isIt);
      return {
        codesUnseen: codesUnseen.map((one) => (isIt(one) ? { ...one, account: has } : one)),
        codesAsked: null,
      };
    });
  } catch {
    // The note stays as it was, and a sign-in with that login finds it.
    return false;
  }
  return isTheirs;
}

/** Says whether whoever is signed in here may have come by a sign-up with this invite, whose answer was lost. */
export async function mayBeIn(settings: CodesSettings, invite: string): Promise<boolean> {
  const { codesUnseen, codesAsked } = await settings.all();
  return codesUnseen.some((one) => one.key === codesAsked && one.invite === invite);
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

/** Forgets the notes of a person who has read that sentence. With one that stays they read it again. */
export const unseenHeard = (settings: CodesSettings, account: string): Promise<void> =>
  settings
    .update(({ codesUnseen }) => ({
      codesUnseen: codesUnseen.filter((one) => one.account !== account),
    }))
    .catch(() => undefined);
