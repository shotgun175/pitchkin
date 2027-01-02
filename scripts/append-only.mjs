// Golden and upcaster fixtures are append-only (spec 12.11), and so are the rows of the authorization
// matrix: CI compares them with the last v* tag. A released upcaster fixture never changes; a released
// golden case or file of rows changes only with a dated entry in
// packages/engine/test/golden/amendments.json that names the file, the tag and the corrected hand
// arithmetic or the changed rule (spec 12.3); nothing released is removed. Before the first tag nothing is released, so
// that comparison passes and says so; in a shallow clone it refuses. With or without a tag, the index
// file the tests read must import and list every fixture, or one could be switched off unseen.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { readAtRef, repoRoot } from './lib/git.mjs';
import { filesAtRef, releaseTag, summary } from './lib/release.mjs';

/** The golden cases: a released one changes only with an amendment. */
const GOLDEN = 'packages/engine/test/golden/cases';

/** The rows of the authorization matrix: a released file of them changes only with an amendment. */
const ROWS = 'apps/worker/test/authz/rows';

/** The upcaster fixtures, frozen for good. */
const UPCAST = 'packages/engine/test/upcast';

/**
 * The folders whose released .json files are compared with the last release, each with the index file
 * that imports its fixtures and the lists there that the tests read. A folder whose tests read it
 * themselves needs no index.
 *
 * @type {{ folder: string, amendable: boolean, index?: { path: string, lists: string[] } }[]}
 */
export const APPEND_ONLY = [
  {
    folder: GOLDEN,
    amendable: true,
    index: { path: `${GOLDEN}/index.ts`, lists: ['GOLDEN_CASES'] },
  },
  { folder: ROWS, amendable: true },
  {
    folder: UPCAST,
    amendable: false,
    index: { path: `${UPCAST}/fixtures.ts`, lists: ['OP_FIXTURES', 'ENGINE_STATES'] },
  },
];

/**
 * Says whether a released file may change with an amendment.
 *
 * @param {string} path A path from the repository root.
 * @returns {boolean} True for a file in an amendable folder.
 */
const isAmendable = (path) =>
  APPEND_ONLY.some(({ folder, amendable }) => amendable && path.startsWith(`${folder}/`));

/** Where an explained change to a released golden case or file of rows is recorded. */
export const AMENDMENTS_PATH = 'packages/engine/test/golden/amendments.json';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TAG = /^v\d+\.\d+\.\d+$/;

/**
 * @typedef {object} Amendment
 * @property {string} date The day of the change, YYYY-MM-DD.
 * @property {string} file The path of the case or the rows from the repository root.
 * @property {string} tag The release the changed file was compared with.
 * @property {string} why The corrected hand arithmetic, or the rule that changed.
 */

/**
 * Says whether a value is a JSON object.
 *
 * @param {unknown} value Any value.
 * @returns {value is Record<string, unknown>} True for an object that is not an array.
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads amendments.json and checks every entry.
 *
 * @param {string} text The file's text.
 * @returns {{ amendments: Amendment[], problems: string[] }} The well-formed entries and the problems.
 */
export function parseAmendments(text) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { amendments: [], problems: [`${AMENDMENTS_PATH} is not valid JSON`] };
  }
  const list = isRecord(data) ? data['amendments'] : undefined;
  if (!Array.isArray(list))
    return { amendments: [], problems: [`${AMENDMENTS_PATH} needs an "amendments" list`] };
  /** @type {unknown[]} */
  const entries = list;
  /** @type {Amendment[]} */
  const amendments = [];
  /** @type {string[]} */
  const problems = [];
  entries.forEach((entry, index) => {
    const where = `${AMENDMENTS_PATH} entry ${index + 1}`;
    if (!isRecord(entry)) {
      problems.push(`${where} is not an object`);
      return;
    }
    const keys = Object.keys(entry).sort();
    if (keys.join(',') !== 'date,file,tag,why') {
      problems.push(
        `${where} has the keys ${keys.join(', ')}; it needs exactly date, file, tag and why`,
      );
      return;
    }
    const { date, file, tag, why } = entry;
    /** @type {string[]} */
    const found = [];
    if (typeof date !== 'string' || !DATE.test(date))
      found.push(`${where}: date is the day of the change, YYYY-MM-DD`);
    if (typeof file !== 'string' || !isAmendable(file) || !file.endsWith('.json')) {
      found.push(
        `${where}: file is a golden case or a matrix row file, a path under ${GOLDEN}/ or ${ROWS}/ ending in .json`,
      );
    }
    if (typeof tag !== 'string' || !TAG.test(tag))
      found.push(`${where}: tag is the release the change was compared with, vX.Y.Z`);
    if (typeof why !== 'string' || why.trim().length < 40) {
      found.push(
        `${where}: why explains the new hand arithmetic or the changed rule in at least 40 characters (spec 12.3)`,
      );
    }
    problems.push(...found);
    if (
      found.length === 0 &&
      typeof date === 'string' &&
      typeof file === 'string' &&
      typeof tag === 'string' &&
      typeof why === 'string'
    ) {
      amendments.push({ date, file, tag, why });
    }
  });
  return { amendments, problems };
}

/**
 * The append-only rule for files a release shipped.
 *
 * @param {string} tag The release tag compared with.
 * @param {Map<string, string>} released Each released fixture's path and text at the tag.
 * @param {Map<string, string | null>} current The same paths' text now, null when the file is gone.
 * @param {Amendment[]} amendments The recorded amendments.
 * @returns {string[]} Problems.
 */
export function appendOnlyProblems(tag, released, current, amendments) {
  /** @type {string[]} */
  const problems = [];
  for (const [path, text] of released) {
    const now = current.get(path) ?? null;
    if (now === null) {
      problems.push(
        `${path} was released in ${tag} and is gone; released fixtures are append-only (spec 12.11)`,
      );
      continue;
    }
    if (now === text) continue;
    if (!isAmendable(path)) {
      problems.push(
        `${path} changed since ${tag}; this fixture is frozen, so add a new one instead (spec 12.11)`,
      );
    } else if (!amendments.some((entry) => entry.file === path && entry.tag === tag)) {
      problems.push(
        `${path} changed since ${tag} and ${AMENDMENTS_PATH} has no entry for it with tag ${tag}; a released golden value or matrix row changes only with a dated, explained amendment (spec 12.3)`,
      );
    }
  }
  return problems;
}

/**
 * Amendments are append-only too: every entry the release shipped is still there, unchanged.
 *
 * @param {string} tag The release tag compared with.
 * @param {Amendment[]} before The entries at the tag.
 * @param {Amendment[]} after The entries now.
 * @returns {string[]} Problems.
 */
export function lostAmendments(tag, before, after) {
  /** @param {Amendment} entry */
  const key = (entry) => JSON.stringify([entry.date, entry.file, entry.tag, entry.why]);
  const now = new Set(after.map(key));
  return before
    .filter((entry) => !now.has(key(entry)))
    .map(
      (entry) =>
        `${AMENDMENTS_PATH}: the entry of ${entry.date} for ${entry.file} was released in ${tag} and is gone or changed; amendments are append-only too (spec 12.11)`,
    );
}

/**
 * Reads which fixtures an index file imports, and which of those its lists hold.
 *
 * @param {string} text The index file's text.
 * @param {string[]} lists The names of its lists.
 * @returns {{ path: string, listed: boolean }[]} Each imported .json path as written, such as ./a.json.
 */
function importsOf(text, lists) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const listed = lists
    .map((name) => new RegExp(`^export const ${name}\\b[\\s\\S]*?^};`, 'm').exec(code)?.[0] ?? '')
    .join('\n');
  return [...code.matchAll(/^import (\w+) from '(\.\/[^']+\.json)'/gm)].map(
    ([, name = '', path = '']) => ({
      path,
      listed: new RegExp(`:\\s*${name}\\s*[,}]`).test(listed),
    }),
  );
}

/**
 * The index rule: each fixture on disk is imported and listed by its folder's index file, and each
 * import names a file that is there. The tests read the lists, so a fixture that is missing from
 * one is a test switched off.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function unlistedFixtures(root) {
  return APPEND_ONLY.flatMap(({ folder, index }) => {
    if (index === undefined) return [];
    const at = join(root, folder);
    const files = existsSync(at)
      ? readdirSync(at, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
          .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
          .sort()
      : [];
    const file = join(root, index.path);
    const imports = importsOf(existsSync(file) ? readFileSync(file, 'utf8') : '', index.lists).map(
      (entry) => ({ ...entry, path: posix.join(folder, entry.path) }),
    );
    return [
      ...files
        .filter((path) => !imports.some((entry) => entry.path === path && entry.listed))
        .map(
          (path) =>
            `${path} is not imported and listed in ${index.path}, so no test reads it; import it there and add it to its list (spec 12.3)`,
        ),
      ...imports
        .filter((entry) => !files.includes(entry.path))
        .map((entry) => `${index.path} imports ${entry.path}, which is not there (spec 12.3)`),
    ];
  });
}

/**
 * Reads the amendments file of the working tree.
 *
 * @param {string} root The repository root.
 * @returns {{ amendments: Amendment[], problems: string[] }} The entries and the problems.
 */
function readAmendments(root) {
  const file = join(root, AMENDMENTS_PATH);
  if (!existsSync(file)) {
    return {
      amendments: [],
      problems: [
        `${AMENDMENTS_PATH} is missing; it records explained changes to released golden cases (spec 12.3)`,
      ],
    };
  }
  return parseAmendments(readFileSync(file, 'utf8'));
}

/**
 * Checks the index files, then compares the fixtures with the last release. Throws in a shallow
 * clone (scripts/lib/release.mjs).
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function releasedFixtureProblems(root) {
  const { amendments, problems } = readAmendments(root);
  problems.push(...unlistedFixtures(root));
  const tag = releaseTag(root);
  if (tag === null) {
    summary('append-only: no v* tag yet, so there are no released fixtures to compare with');
    return problems;
  }
  /** @type {Map<string, string>} */
  const released = new Map();
  for (const { folder } of APPEND_ONLY) {
    const paths = filesAtRef(tag, folder, root).filter((path) => path.endsWith('.json'));
    if (paths.length === 0) {
      summary(
        `append-only: ${tag} has no ${folder}, so its fixtures are compared from the next release`,
      );
    }
    for (const path of paths) released.set(path, readAtRef(tag, path, root) ?? '');
  }
  /** @type {Map<string, string | null>} */
  const current = new Map();
  for (const path of released.keys()) {
    const file = join(root, path);
    current.set(path, existsSync(file) ? readFileSync(file, 'utf8') : null);
  }
  problems.push(...appendOnlyProblems(tag, released, current, amendments));
  const before = readAtRef(tag, AMENDMENTS_PATH, root);
  if (before !== null)
    problems.push(...lostAmendments(tag, parseAmendments(before).amendments, amendments));
  if (problems.length === 0 && released.size > 0) {
    summary(
      `append-only: against ${tag} the ${released.size} released fixture(s) are unchanged or amended`,
    );
  }
  return problems;
}

if (isMain(import.meta.url)) {
  /** @type {string[]} */
  let problems;
  try {
    problems = releasedFixtureProblems(repoRoot());
  } catch (error) {
    problems = [error instanceof Error ? error.message : String(error)];
  }
  report('append-only', problems);
}
