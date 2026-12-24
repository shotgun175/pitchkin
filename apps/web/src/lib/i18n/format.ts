// Puts a message together. The build has read it already (catalog-plugin.ts), so the phone parses nothing.
// The service worker uses this file too: it takes nothing from the page or from Svelte.
import { formatCount } from './intl.ts';

/** A piece of a message: a text, an argument, the number of the plural around it, or a choice. */
export type Part =
  | string
  | { a: string }
  | { n: 1 }
  | { k: 'cardinal' | 'ordinal' | 'select'; a: string; o: Record<string, Part[]> };
/** A message as the build writes it. */
export type Compiled = string | Part[];
/** Text that a person typed. */
export type Raw = { raw: string };
export type Args = Record<string, string | number | Raw>;

type Shown = { text: string; raw: boolean };

/** While the app is made and tested a mistake stops it; what people use shows the best it has. */
function mistake(what: string): void {
  if (__PK_CONFIG__.env === 'dev') throw new Error(what);
}

/** Stands where an argument is missing, so that a sentence never reads as if nothing were. */
const MISSING = '\u2026';
/** Signs that turn or end a direction: a name that has them could turn the words beside it round. */
const TURNS = /[\u202A-\u202E\u2066-\u2069]/g;
/** The same, and first a whole pair with none inside, as format() writes around a name. */
const PAIRS = /(\u2068[^\u202A-\u202E\u2066-\u2069]*\u2069)|[\u202A-\u202E\u2066-\u2069]/g;

/** Makes a name safe to stand beside other words. */
export const withoutTurns = (name: string): string => name.replace(TURNS, '');

/** Does the same for a title, which is a name, or a text of the app that holds its names apart. */
export const withPairs = (title: string): string => title.replace(PAIRS, '$1');

/** Reads one entry, and never what every object has, such as "constructor". */
const own = <T>(entries: Record<string, T>, name: string): T | undefined =>
  Object.hasOwn(entries, name) ? entries[name] : undefined;

/** Finds the branch of a choice, and the number that "#" stands for in it. */
function choose(
  part: Extract<Part, { k: string }>,
  value: string | number | Raw | undefined,
  locale: string,
  region: string,
): { branch: Part[]; count: string } {
  let branch: Part[] | undefined;
  let count = MISSING;
  if (part.k === 'select') {
    if (typeof value === 'string') branch = own(part.o, value);
    // Taking "other" here could tell a person that nothing is owed. It stands for the value "other" alone.
    if (branch === undefined) {
      if (value !== undefined) mistake(`the argument ${part.a} is none of the choices`);
      return { branch: [MISSING], count };
    }
  } else if (typeof value === 'number') {
    count = formatCount(value, region);
    branch =
      own(part.o, `=${value}`) ??
      own(part.o, new Intl.PluralRules(locale, { type: part.k }).select(value));
  } else if (value !== undefined) mistake(`the argument ${part.a} is not a number`);
  return { branch: branch ?? part.o['other'] ?? [], count };
}

function walk(parts: Part[], args: Args, locale: string, region: string, count: string): Shown[] {
  return parts.flatMap((part): Shown[] => {
    if (typeof part === 'string') return [{ text: part, raw: false }];
    if ('n' in part) return [{ text: count, raw: false }];
    const value = own(args, part.a);
    if (value === undefined) mistake(`the argument ${part.a} is missing`);
    if ('k' in part) {
      const chosen = choose(part, value, locale, region);
      return walk(chosen.branch, args, locale, region, part.k === 'select' ? count : chosen.count);
    }
    if (value === undefined) return [{ text: MISSING, raw: false }];
    if (typeof value === 'object') return [{ text: withoutTurns(value.raw), raw: true }];
    return [{ text: typeof value === 'number' ? formatCount(value, region) : value, raw: false }];
  });
}

/**
 * Puts a message together.
 *
 * @param m The message.
 * @param args Its arguments. What a person typed goes in as { raw }.
 * @param locale The language, for the plurals.
 * @param region The region, for the numbers.
 * @returns The pieces in order, with "\u2026" for an argument that is missing; raw ones are what a person typed, and are only ever shown as text.
 */
export function formatParts(m: Compiled, args: Args, locale: string, region = locale): Shown[] {
  return walk(typeof m === 'string' ? [m] : m, args, locale, region, '');
}

/**
 * Puts a message together as one text, for a label or a notice. What a person typed sits between two
 * signs that nobody sees, so a name that runs from right to left does not turn the words around it.
 */
export function format(m: Compiled, args: Args, locale: string, region = locale): string {
  return formatParts(m, args, locale, region)
    .map(({ text, raw }) => (raw ? `\u2068${text}\u2069` : text))
    .join('');
}

/**
 * Finds the message of a key.
 *
 * @param key The key.
 * @param catalog The texts of the language.
 * @param english The English texts, for a key that the language has not.
 * @returns The message, or nothing where no language has it.
 */
export function textFor(
  key: string,
  catalog: Record<string, Compiled>,
  english: Record<string, Compiled>,
): Compiled {
  const message = own(catalog, key);
  if (message === undefined) mistake(`there is no text with the key ${key}`);
  return message ?? own(english, key) ?? '';
}
