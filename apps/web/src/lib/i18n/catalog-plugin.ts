// Reads the texts of the app, messages/<language>.json, when the app is built, and stops the build at a
// text that a phone could not show. The app gets them as modules:
//   virtual:catalog/<language>    every text of a language; in the built app, English has only those of FIRST
//   virtual:catalog/rest          the other English texts, which come with every route but the first page
//   virtual:catalog/<group>       the texts of every language whose keys start with that group
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';
import type { Plugin } from 'vite';
import type { Compiled, Part } from './format.ts';
import { pseudo } from './pseudo.ts';

/** The texts of a language by key. */
export type Catalog = Record<string, Compiled>;
/** What the files hold: the texts by language, what is wrong, and how many languages have a file. */
export type Built = { catalogs: Record<string, Catalog>; problems: string[]; languages: number };

const FOLDER = fileURLToPath(new URL('./messages', import.meta.url));
const ENGLISH = 'en';
const PSEUDO = 'en-XA';
/** Groups that a module holds in every language: the service worker and a time take one of any language. */
const GROUPS = ['push', 'time'];
const KEY = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9_]+)+$/;
/**
 * The English texts that every phone loads before it shows anything: whole groups, and single keys. They are
 * what the frame, its banners, the welcome screen and the list of the groups say. check:build refuses a build
 * in which another text is named there.
 */
const FIRST = {
  groups: 'app banner broken ended error frame install paste tab time ui welcome'.split(' '),
  keys: [
    ...[
      'groups.away',
      'groups.away_unused',
      'groups.empty',
      'groups.empty_guest',
      'groups.gone',
      'groups.keeps_trying',
    ],
    ...[
      'groups.left_purged',
      'groups.left_unsent',
      'groups.nameless',
      'groups.new',
      'groups.not_loaded',
    ],
    ...['groups.people', 'groups.refused', 'groups.waiting', 'groups.what_for'],
  ],
};
const REST = 'rest';
const NOTE_LENGTH = 10;
const REFUSED = new Map<TYPE, string>([
  [TYPE.number, 'a number argument; pass it as text from intl.ts'],
  [TYPE.date, 'a date argument; pass it as text from intl.ts'],
  [TYPE.time, 'a time argument; pass it as text from intl.ts'],
  [TYPE.tag, 'a tag'],
]);

/** Says whether a text has a sign that a person sees. */
const isSeen = (text: string): boolean => /[^\p{White_Space}\p{Cf}\p{Cc}]/u.test(text);
/** What no message may hold, and why. */
const NEVER: [RegExp, string][] = [
  [/[\u2012-\u2015]/, 'has a long dash; write it another way'],
  [/^\s|\s$/, 'has a space at one end; the page sees to the room around a text'],
  // The two joiners belong inside words and emoji; format.ts sees to the direction of a name.
  [/(?![\u200C\u200D])[\p{Cf}\p{Cc}]/u, 'has a sign that nobody sees'],
  [
    /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i,
    'has an entity, which would show as it is; write the sign',
  ],
];

/** Lists the names that stand twice in one object of a JSON text; reading it keeps only the last. */
function twiceIn(json: string): string[] {
  const twice: string[] = [];
  const open: Set<string>[] = [];
  for (const [sign, name] of json.matchAll(/("(?:[^"\\]|\\.)*")\s*:|"(?:[^"\\]|\\.)*"|[{}]/g)) {
    if (sign === '{') open.push(new Set());
    else if (sign === '}') open.pop();
    else if (name !== undefined) {
      const text = JSON.parse(name) as string;
      if (open.at(-1)?.has(text)) twice.push(text);
      open.at(-1)?.add(text);
    }
  }
  return twice;
}

/** Turns what the parser read into parts, and joins texts that follow each other. */
function compile(elements: MessageFormatElement[], locale: string): Part[] {
  const parts: Part[] = [];
  for (const element of elements) {
    const refused = REFUSED.get(element.type);
    if (refused !== undefined) throw new Error(`has ${refused}`);
    if (element.type === TYPE.literal) {
      // An apostrophe before a brace turns an argument into text.
      if (/[{}]/.test(element.value))
        throw new Error('shows a brace; write \u2019 where an apostrophe stands before one');
      const last = parts.at(-1);
      if (typeof last === 'string') parts[parts.length - 1] = last + element.value;
      else parts.push(element.value);
    } else if (element.type === TYPE.pound) parts.push({ n: 1 });
    else if (element.type === TYPE.argument) parts.push({ a: element.value });
    else if (element.type === TYPE.select || element.type === TYPE.plural) {
      const kind = element.type === TYPE.select ? 'select' : element.pluralType;
      if (kind === undefined) throw new Error('has a plural of no kind');
      if (element.type === TYPE.plural && element.offset !== 0)
        throw new Error('has a plural with an offset');
      if (kind !== 'select') {
        const known = new Intl.PluralRules(locale, { type: kind }).resolvedOptions();
        for (const name of Object.keys(element.options))
          if (!name.startsWith('=') && !known.pluralCategories.some((one) => one === name))
            throw new Error(`has the plural category ${name}, which ${locale} has not`);
      }
      for (const [name, { value }] of Object.entries(element.options))
        if (value.every((one) => one.type === TYPE.literal && !isSeen(one.value)))
          throw new Error(`has a choice whose branch ${name} is empty`);
      const branches = Object.entries(element.options).map(([name, branch]) => [
        name,
        compile(branch.value, locale),
      ]);
      parts.push({
        k: kind,
        a: element.value,
        o: Object.fromEntries(branches) as Record<string, Part[]>,
      });
    }
  }
  return parts;
}

/**
 * Reads one message.
 *
 * @param message The message, in ICU syntax with arguments, plural, selectordinal and select.
 * @param locale Its language, which says which plurals there are.
 * @returns The message as the app takes it.
 * @throws {Error} When it cannot be read or holds something else.
 */
export function compileMessage(message: string, locale: string): Compiled {
  let elements: MessageFormatElement[];
  try {
    elements = parse(message, { shouldParseSkeletons: false });
  } catch (error) {
    throw new Error(`cannot be read: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  const parts = compile(elements, locale);
  const [first] = parts;
  return parts.length === 1 && typeof first === 'string' ? first : parts;
}

/** Lists the arguments of a message, sorted, each once. */
export function argumentsOf(m: Compiled): string {
  const names = new Set<string>();
  const add = (parts: Part[]): void => {
    for (const part of parts) {
      if (typeof part === 'string' || 'n' in part) continue;
      names.add(part.a);
      if ('k' in part) Object.values(part.o).forEach(add);
    }
  };
  if (typeof m !== 'string') add(m);
  return [...names].sort().join(', ');
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads the file of one language. */
function readCatalog(text: string, locale: string, refuse: (what: string) => void): Catalog {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (error) {
    refuse(`cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  }
  if (!isObject(file)) {
    refuse('must be an object of keys');
    return {};
  }
  for (const name of twiceIn(text)) refuse(`${name}: stands there twice`);
  const catalog: Catalog = {};
  let before = '';
  for (const [key, entry] of Object.entries(file)) {
    if (!KEY.test(key)) refuse(`${key}: is not a key such as "group.title"`);
    if (key < before) refuse(`${key}: stands after ${before}; sort the keys`);
    before = key;
    // A key whose text is refused is still a key, so nothing else is said to be missing.
    catalog[key] = '';
    const { message, note } = isObject(entry) ? entry : {};
    if (typeof message !== 'string' || !isSeen(message)) {
      refuse(`${key}: has no message`);
      continue;
    }
    if (typeof note !== 'string' || note.trim().length < NOTE_LENGTH)
      refuse(
        `${key}: needs a note of ${NOTE_LENGTH} characters or more that says where the text stands and what each argument is`,
      );
    // A soft hyphen says where a long word may break; English words are short enough.
    const read = locale === ENGLISH ? message : message.replace(/(?<=\p{L})\u00AD(?=\p{L})/gu, '');
    for (const [never, why] of NEVER) if (never.test(read)) refuse(`${key}: ${why}`);
    try {
      catalog[key] = compileMessage(message, locale);
    } catch (error) {
      refuse(`${key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return catalog;
}

/**
 * Reads the texts of every language.
 *
 * @param files The text of each file by its language, English among them.
 * @param withPseudo Whether to add the made-up language.
 * @returns The texts by language, English first, and what is wrong with them.
 */
export function buildCatalogs(files: Record<string, string>, withPseudo: boolean): Built {
  const problems: string[] = [];
  const catalogs: Record<string, Catalog> = {};
  const read = (locale: string): Catalog =>
    (catalogs[locale] = readCatalog(files[locale] ?? '', locale, (what) =>
      problems.push(`${locale}.json: ${what}`),
    ));
  const english = read(ENGLISH);
  for (const locale of Object.keys(files).filter((name) => name !== ENGLISH)) {
    const catalog = read(locale);
    // Texts that were refused have no arguments to compare.
    if (problems.length > 0) continue;
    for (const key of new Set([...Object.keys(english), ...Object.keys(catalog)])) {
      const [ours, theirs] = [english[key], catalog[key]];
      if (theirs === undefined) problems.push(`${locale}.json: ${key}: is missing`);
      else if (ours === undefined) problems.push(`${locale}.json: ${key}: is not in English`);
      else if (argumentsOf(ours) !== argumentsOf(theirs))
        problems.push(
          `${locale}.json: ${key}: takes (${argumentsOf(theirs)}), but English (${argumentsOf(ours)})`,
        );
    }
  }
  if (withPseudo)
    catalogs[PSEUDO] = Object.fromEntries(
      Object.entries(english).map(([key, message]) => [key, pseudo(message)]),
    );
  return { catalogs, problems, languages: Object.keys(files).length };
}

/** Reads the files of a folder, by language. */
export function readMessages(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => [name.slice(0, -'.json'.length), readFileSync(join(folder, name), 'utf8')]),
  );
}

/** The texts of floor.js, in its order. */
const FLOOR_KEYS = ['floor.title', 'floor.body', 'floor.blocked.title', 'floor.blocked.body'];
type FloorTexts = [oldTitle: string, oldText: string, blockedTitle: string, blockedText: string];

/**
 * Takes the texts of the page for phones that cannot run the app, which loads no catalog.
 *
 * @param catalogs The texts by language.
 * @returns By language, the title and the text for an old phone, then those for blocked storage.
 */
export function floorTextsOf(catalogs: Record<string, Catalog>): Record<string, FloorTexts> {
  return Object.fromEntries(
    Object.entries(catalogs).map(([locale, catalog]) => {
      const texts = FLOOR_KEYS.map((key) => {
        const message = catalog[key];
        if (typeof message !== 'string') throw new Error(`${locale}: ${key} must be a plain text`);
        return message;
      });
      return [locale, texts as FloorTexts];
    }),
  );
}

/** Takes the texts of the first page out of a catalog, or all the others. */
function partOf(catalog: Catalog, isFirst: boolean): Catalog {
  const isThere = (key: string): boolean =>
    FIRST.groups.includes(key.slice(0, key.indexOf('.'))) || FIRST.keys.includes(key);
  return Object.fromEntries(Object.entries(catalog).filter(([key]) => isThere(key) === isFirst));
}

/**
 * Gives the app its texts.
 *
 * @param options Whether the build has the made-up language, and whether English comes in two parts. A test
 *   mounts parts of a screen without the route that brings the second one, so it takes English whole.
 * @returns The plugin.
 */
export function catalogPlugin({
  pseudo: withPseudo,
  isSplit = false,
}: {
  pseudo: boolean;
  isSplit?: boolean;
}): Plugin {
  const prefix = 'virtual:catalog/';
  const own = `\0${prefix}`;
  return {
    name: 'pitchkin-catalog',
    resolveId: (id) => (id.startsWith(prefix) ? `\0${id}` : null),
    load(id) {
      if (!id.startsWith(own)) return null;
      const { catalogs, problems } = buildCatalogs(readMessages(FOLDER), withPseudo);
      if (problems.length > 0) throw new Error(problems.join('\n'));
      for (const name of readdirSync(FOLDER)) this.addWatchFile(join(FOLDER, name));
      const name = id.slice(own.length);
      let content: unknown = catalogs[name];
      if (name === REST || (name === ENGLISH && isSplit))
        content = partOf(catalogs[ENGLISH] ?? {}, name === ENGLISH);
      if (GROUPS.includes(name))
        content = Object.fromEntries(
          Object.entries(catalogs).map(([locale, catalog]) => [
            locale,
            Object.fromEntries(
              Object.entries(catalog).filter(([key]) => key.startsWith(`${name}.`)),
            ),
          ]),
        );
      if (content === undefined) throw new Error(`this build has no language ${name}`);
      return `export default ${JSON.stringify(content)};`;
    },
    hotUpdate({ file }) {
      if (!file.endsWith('.json') || join(file, '..') !== join(FOLDER)) return undefined;
      return [...this.environment.moduleGraph.idToModuleMap.values()].filter(({ id }) =>
        id?.startsWith(own),
      );
    },
  };
}
