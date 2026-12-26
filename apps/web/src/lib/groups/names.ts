// Names that look alike. One person may take the name of another to be paid in their place, and two real
// people may share one, so the app warns and never refuses.
import { GroupStateSchema, normalizeText, parseWith, SeatStateSchema } from '@pitchkin/engine';

/**
 * The code points of letters of the Cyrillic and the Greek alphabet, and some of the Latin one, that look like
 * a plain Latin letter, small or large. Which case looks like it is not told apart: a name begins with a large
 * letter, and a nu is an N there. It is short on purpose, so it misses some tricks.
 */
const LOOKS_LIKE: ReadonlyMap<string, string> = new Map(
  Object.entries({
    a: [0x430, 0x3b1, 0x251],
    b: [0x432, 0x3b2],
    c: [0x441, 0x3f2],
    d: [0x501, 0x111],
    e: [0x435, 0x3b5, 0x454],
    g: [0x261],
    h: [0x43d, 0x4bb, 0x3b7],
    i: [0x456, 0x3b9, 0x4cf],
    j: [0x458, 0x3f3],
    k: [0x43a, 0x3ba],
    l: [0x142],
    m: [0x43c, 0x3bc],
    n: [0x3bd],
    o: [0x43e, 0x3bf, 0xf8],
    p: [0x440, 0x3c1],
    q: [0x51b],
    s: [0x455],
    t: [0x442, 0x3c4],
    u: [0x57d],
    v: [0x475],
    w: [0x51d],
    x: [0x445, 0x3c7],
    y: [0x443, 0x3c5, 0x4af],
    z: [0x3b6],
  }).flatMap(([latin, others]) =>
    others.map((other): [string, string] => [String.fromCodePoint(other), latin]),
  ),
);

/** Marks on letters of the alphabets in which a name is read without them. In others a mark is a vowel. */
const EXTRA_MARKS =
  /(?<=[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hebrew}]\p{M}*)\p{M}/gu;
/** What nobody sees, and the spaces. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{White_Space}]/gu;

/** Gives the same text for names that a person would take for one. It is for comparing, and never shown. */
export function skeleton(name: string): string {
  // As it would be kept, which is without the signs that control something.
  const plain = normalizeText(name, 'line')
    .normalize('NFKD')
    .replace(UNSEEN, '')
    .replace(EXTRA_MARKS, '');
  // First to large letters, so that a long s, a sharp s and an i without a dot become what they look like.
  const folded = plain.toUpperCase().toLowerCase().normalize('NFKD').replace(EXTRA_MARKS, '');
  return [...folded]
    .map((sign) => LOOKS_LIKE.get(sign) ?? sign)
    .join('')
    .normalize('NFKC');
}

/** The alphabets that share letters. Others stand beside Latin in honest names. */
const ALPHABETS = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u];

/** Says whether one word has letters of two alphabets that share some. */
const isMixed = (name: string): boolean =>
  (
    normalizeText(name, 'line')
      .normalize('NFKC')
      .match(/[\p{L}\p{M}]+/gu) ?? []
  ).some((word) => ALPHABETS.filter((alphabet) => alphabet.test(word)).length > 1);

/** Finds the name that a new one could be taken for. */
export function sameName(name: string, taken: readonly string[]): string | undefined {
  const wanted = skeleton(name);
  return wanted === '' ? undefined : taken.find((other) => skeleton(other) === wanted);
}

/**
 * Says what to warn of before a name is added.
 *
 * @param name The new name.
 * @param taken The names that are there, also those that wait to be sent.
 */
export function nameWarning(name: string, taken: string[]): 'same' | 'mixed' | null {
  if (sameName(name, taken) !== undefined) return 'same';
  return isMixed(name) ? 'mixed' : null;
}

/** What is wrong with a name that somebody typed: nothing is left to see, or it is too long. */
export type NameProblem = 'empty' | 'long' | null;

const problemOf = (rule: Parameters<typeof parseWith>[0], name: string): NameProblem => {
  const read = parseWith(rule, name);
  if (read.ok) return null;
  return read.issues.some(({ code }) => code === 'too_long') ? 'long' : 'empty';
};

/**
 * Asks the rule of the server about the name that somebody typed for a group. Only for text that the person has
 * changed: a phone may count some scripts higher than the server did, and a name that came from there is fine.
 */
export const groupNameProblem = (name: string): NameProblem =>
  problemOf(GroupStateSchema.entries.name, name);

/** Does the same for the name of a person. */
export const personNameProblem = (name: string): NameProblem =>
  problemOf(SeatStateSchema.entries.name, name);
