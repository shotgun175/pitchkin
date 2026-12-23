// The last release the expand-only, frozen-migration and append-only checks compare with (spec
// 10.10, 12.11; plan 1b settles 18.6): the highest v* tag, read only from a clone with the full
// history, because a shallow clone cannot tell "no release yet" from "no tags fetched".
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions } from '../lockfile-lint.mjs';
import { git } from './git.mjs';

/** The tracked record of the first release's version, null until there is one. */
export const FIRST_RELEASE_PATH = 'scripts/first-release.json';

/**
 * Returns the highest release tag.
 *
 * @param {string[]} tags Tag names.
 * @returns {string | null} The highest vX.Y.Z, or null when there is none.
 */
export function lastReleaseTag(tags) {
  const releases = tags.map((tag) => tag.trim()).filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  releases.sort((a, b) => compareVersions(b.slice(1), a.slice(1)));
  return releases[0] ?? null;
}

/**
 * Says whether a clone is shallow.
 *
 * @param {string} root The repository root.
 * @returns {boolean} True when git keeps only part of the history.
 */
export function isShallow(root) {
  return git(['rev-parse', '--is-shallow-repository'], root).trim() === 'true';
}

/**
 * Returns the last release tag. Refuses a shallow clone, and a clone without tags once
 * package.json is past the recorded first release.
 *
 * @param {string} root The repository root.
 * @returns {string | null} The highest vX.Y.Z tag, or null before the first release.
 */
export function releaseTag(root) {
  if (isShallow(root)) {
    throw new Error(
      'this clone is shallow, so a missing v* tag cannot be told from no release; fetch the whole history (actions/checkout with fetch-depth: 0, or git fetch --unshallow --tags) and run it again',
    );
  }
  const tag = lastReleaseTag(git(['tag', '--list', 'v*'], root).split('\n'));
  const record = join(root, FIRST_RELEASE_PATH);
  if (tag !== null || !existsSync(record)) return tag;
  const first = JSON.parse(readFileSync(record, 'utf8')).version;
  if (first === null) return null;
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (compareVersions(version, first) <= 0) return null;
  throw new Error(
    `this clone has no v* tag, but ${FIRST_RELEASE_PATH} says ${first} was released and package.json is at ${version}; run git fetch --tags and run it again`,
  );
}

/**
 * Lists the files under a folder as they are at a tag or commit.
 *
 * @param {string} ref The tag or commit.
 * @param {string} folder A folder relative to the root, with forward slashes.
 * @param {string} root The repository root.
 * @returns {string[]} Paths relative to the root, in git's order; none when the folder did not exist.
 */
export function filesAtRef(ref, folder, root) {
  return git(['ls-tree', '-r', '--name-only', '-z', ref, '--', folder], root)
    .split('\0')
    .filter((path) => path !== '');
}

/**
 * Prints a line and adds it to the GitHub Actions job summary when the job has one.
 *
 * @param {string} line The line.
 * @returns {void}
 */
export function summary(line) {
  console.log(line);
  const file = process.env['GITHUB_STEP_SUMMARY'];
  if (file !== undefined && file !== '') appendFileSync(file, `${line}\n`);
}
