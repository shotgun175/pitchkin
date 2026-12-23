// The lockfile lint (spec 11.11, 15.2): registry packages only, each with an integrity hash;
// workspace links only to workspaces; Svelte at or above its floor. Every tracked lockfile is linted.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { listFiles, repoRoot } from './lib/git.mjs';

export const REGISTRY = 'https://registry.npmjs.org/';

/** Version floors that CI enforces wherever the package appears (spec 15.1). */
/** @type {Record<string, string>} */
export const MIN_VERSIONS = { svelte: '5.57.2' };

/**
 * @typedef {object} LockEntry
 * @property {string} [name] Package name (root and workspace entries).
 * @property {string} [version] Installed version.
 * @property {string} [resolved] Where npm fetched it from, or the workspace path of a link.
 * @property {string} [integrity] Subresource integrity hash.
 * @property {boolean} [link] True for a link to a workspace.
 * @property {boolean} [dev] True when only development dependencies reach it.
 * @property {boolean} [inBundle] Claims it ships inside its parent's tarball; always rejected.
 * @property {unknown} [license] The license npm recorded.
 */

/**
 * @typedef {object} Lockfile
 * @property {number} [lockfileVersion] The lockfile format.
 * @property {Record<string, LockEntry>} [packages] Entries keyed by install path.
 */

/**
 * Returns the package name of a lockfile key, or an empty string for root and workspace keys.
 *
 * @param {string} key A key such as node_modules/@scope/name or node_modules/a/node_modules/b.
 * @returns {string} The package name.
 */
export function packageName(key) {
  const marker = 'node_modules/';
  const at = key.lastIndexOf(marker);
  return at === -1 ? '' : key.slice(at + marker.length);
}

/**
 * Compares x.y.z versions numerically; a prerelease sorts before its release.
 *
 * @param {string} a A version.
 * @param {string} b Another version.
 * @returns {number} Negative, zero or positive.
 */
export function compareVersions(a, b) {
  /**
   * @param {string} version A version.
   * @returns {{ parts: number[], pre: string }} Its numbers and prerelease.
   */
  const parse = (version) => {
    const [core = '', pre = ''] = version.split('-', 2);
    return { parts: core.split('.').map((part) => Number.parseInt(part, 10) || 0), pre };
  };
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left.parts[i] ?? 0) - (right.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.pre === right.pre) return 0;
  if (left.pre === '') return 1;
  if (right.pre === '') return -1;
  return left.pre < right.pre ? -1 : 1;
}

/**
 * Says why an inBundle entry is rejected: a lint that trusted the flag would skip the entry,
 * while npm ignores it and installs from the entry's own "resolved".
 *
 * @param {string} where The file or entry.
 * @returns {string} The problem.
 */
export function inBundleProblem(where) {
  return `${where} is marked inBundle; npm ignores that and installs from "resolved", so no entry may carry it`;
}

/**
 * Fails npm-shrinkwrap.json, which npm prefers over package-lock.json and no check here reads.
 *
 * @param {string[]} paths Repository paths.
 * @returns {string[]} Problems.
 */
export function shrinkwrapProblems(paths) {
  return paths
    .filter((path) => basename(path).toLowerCase() === 'npm-shrinkwrap.json')
    .map((path) => `${path}: npm installs from it instead of package-lock.json; delete it`);
}

/**
 * Says whether a folder matches the workspace globs; a later "!" glob takes it out again.
 *
 * @param {string} folder A lockfile key or link target.
 * @param {string[]} globs The "workspaces" list of package.json.
 * @returns {boolean} True for a workspace.
 */
function isWorkspace(folder, globs) {
  if (folder.split('/').some((part) => part === '' || part === '.' || part === '..')) return false;
  let matched = false;
  for (const glob of globs) {
    const negated = glob.startsWith('!');
    const source = glob
      .slice(negated ? 1 : 0)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*+/g, (stars) => (stars === '*' ? '[^/]*' : '.*'));
    if (new RegExp(`^${source}$`).test(folder)) matched = !negated;
  }
  return matched;
}

/**
 * Lints one parsed lockfile.
 *
 * @param {string} file The lockfile's path, for messages.
 * @param {Lockfile} lock The parsed lockfile.
 * @param {string[]} [globs] The "workspaces" list of the package.json beside it; none when omitted.
 * @returns {string[]} Problems.
 */
export function lockfileProblems(file, lock, globs = []) {
  /** @type {string[]} */
  const problems = [];
  if (lock.lockfileVersion !== 3) {
    problems.push(
      `${file}: lockfileVersion is ${String(lock.lockfileVersion)}; npm 9 or later writes 3`,
    );
  }
  const packages = lock.packages ?? {};
  const local = Object.keys(packages).filter((key) => key !== '' && !key.includes('node_modules/'));
  const workspaces = new Set(local.filter((key) => isWorkspace(key, globs)));
  for (const [key, entry] of Object.entries(packages)) {
    if (entry.inBundle === true) problems.push(inBundleProblem(`${file}: ${key}`));
    if (key === '' || workspaces.has(key)) continue;
    if (local.includes(key)) {
      problems.push(`${file}: ${key} is not a workspace in package.json`);
      continue;
    }
    if (entry.link === true) {
      if (entry.resolved === undefined || !workspaces.has(entry.resolved)) {
        problems.push(
          `${file}: ${key} links to ${String(entry.resolved)}, which is not a workspace of this repository`,
        );
      }
      continue;
    }
    if (!(entry.resolved ?? '').startsWith(REGISTRY)) {
      problems.push(
        `${file}: ${key} comes from ${String(entry.resolved)}; only ${REGISTRY} is allowed`,
      );
    }
    if (!/^sha(1|256|384|512)-/.test(entry.integrity ?? ''))
      problems.push(`${file}: ${key} has no integrity hash`);
    const name = entry.name ?? packageName(key);
    const floor = MIN_VERSIONS[name];
    if (
      floor !== undefined &&
      entry.version !== undefined &&
      compareVersions(entry.version, floor) < 0
    ) {
      problems.push(`${file}: ${name} ${entry.version} is below the floor ${floor} (spec 15.1)`);
    }
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  const paths = listFiles(root);
  const lockfiles = paths.filter((path) => basename(path) === 'package-lock.json');
  const { workspaces = [] } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const problems = shrinkwrapProblems(paths);
  if (!lockfiles.includes('package-lock.json'))
    problems.push('package-lock.json: missing at the root');
  for (const file of lockfiles) {
    const lock = JSON.parse(readFileSync(join(root, file), 'utf8'));
    // The globs are the root's; a lockfile anywhere else may hold no local packages.
    const globs = file === 'package-lock.json' ? workspaces : [];
    problems.push(...lockfileProblems(file, lock, globs));
  }
  report('lockfile-lint', problems);
}
