// Golden and upcaster fixtures are append-only (spec 12.11): CI compares them with the last v* tag.
// A released upcaster fixture never changes; a released golden case changes only with a dated entry
// in packages/engine/test/golden/amendments.json that names the file, the tag and the corrected hand
// arithmetic (spec 12.3); nothing released is removed. Before the first tag nothing is released, so
// the check passes and says so (plan 1b settles 18.6 this way); in a shallow clone it refuses.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { readAtRef, repoRoot } from './lib/git.mjs';
import { filesAtRef, releaseTag, summary } from './lib/release.mjs';

/** The golden cases: a released one changes only with an amendment. */
const GOLDEN = 'packages/engine/test/golden/cases';

/**
 * The folders whose released .json files are compared with the last release. Plan 1d adds its
 * authorization fixture folder here.
 *
 * @type {{ folder: string, amendable: boolean }[]}
 */
export const APPEND_ONLY = [
  { folder: GOLDEN, amendable: true },
  { folder: 'packages/engine/test/upcast', amendable: false },
];

/** Where an explained change to a released golden case is recorded. */
export const AMENDMENTS_PATH = 'packages/engine/test/golden/amendments.json';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TAG = /^v\d+\.\d+\.\d+$/;

/**
 * @typedef {object} Amendment
 * @property {string} date The day of the change, YYYY-MM-DD.
 * @property {string} file The case's path from the repository root.
 * @property {string} tag The release the changed case was compared with.
 * @property {string} why The corrected hand arithmetic.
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
    if (typeof file !== 'string' || !file.startsWith(`${GOLDEN}/`) || !file.endsWith('.json')) {
      found.push(`${where}: file is a golden case, a path under ${GOLDEN}/ ending in .json`);
    }
    if (typeof tag !== 'string' || !TAG.test(tag))
      found.push(`${where}: tag is the release the change was compared with, vX.Y.Z`);
    if (typeof why !== 'string' || why.trim().length < 40) {
      found.push(
        `${where}: why explains the new hand arithmetic in at least 40 characters (spec 12.3)`,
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
    const amendable = APPEND_ONLY.some(
      (rule) => rule.amendable && path.startsWith(`${rule.folder}/`),
    );
    if (!amendable) {
      problems.push(
        `${path} changed since ${tag}; this fixture is frozen, so add a new one instead (spec 12.11)`,
      );
    } else if (!amendments.some((entry) => entry.file === path && entry.tag === tag)) {
      problems.push(
        `${path} changed since ${tag} and ${AMENDMENTS_PATH} has no entry for it with tag ${tag}; a released golden value changes only with a dated, explained amendment (spec 12.3)`,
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
 * Compares the fixtures with the last release. Throws in a shallow clone (scripts/lib/release.mjs).
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function releasedFixtureProblems(root) {
  const { amendments, problems } = readAmendments(root);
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
