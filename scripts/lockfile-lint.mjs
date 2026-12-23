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
 * @property {boolean} [inBundle] True when it ships inside its parent's tarball.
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
 * Lints one parsed lockfile.
 *
 * @param {string} file The lockfile's path, for messages.
 * @param {Lockfile} lock The parsed lockfile.
 * @returns {string[]} Problems.
 */
export function lockfileProblems(file, lock) {
  /** @type {string[]} */
  const problems = [];
  if (lock.lockfileVersion !== 3) {
    problems.push(
      `${file}: lockfileVersion is ${String(lock.lockfileVersion)}; npm 9 or later writes 3`,
    );
  }
  const packages = lock.packages ?? {};
  const workspaces = new Set(
    Object.keys(packages).filter((key) => key !== '' && !key.includes('node_modules/')),
  );
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '' || workspaces.has(key) || entry.inBundle === true) continue;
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
    const name = packageName(key);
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
  const lockfiles = listFiles(root).filter((path) => basename(path) === 'package-lock.json');
  const problems = lockfiles.includes('package-lock.json')
    ? []
    : ['package-lock.json: missing at the root'];
  for (const file of lockfiles) {
    problems.push(...lockfileProblems(file, JSON.parse(readFileSync(join(root, file), 'utf8'))));
  }
  report('lockfile-lint', problems);
}
