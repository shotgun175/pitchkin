// The license tiers of spec 15.2, read from the root package-lock.json only. A package is in the
// production tier unless the lockfile marks it "dev": true (plan 1b settles 18.6 this way).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';
import { inBundleProblem, packageName } from './lockfile-lint.mjs';

/** Licenses allowed for anything that ships to phones or the Worker. */
export const PRODUCTION_LICENSES = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
]);

/** Licenses allowed for development tools, which never ship. */
export const DEVELOPMENT_LICENSES = new Set([
  ...PRODUCTION_LICENSES,
  'MPL-2.0',
  'CC-BY-4.0',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'Python-2.0',
  'Unlicense',
]);

/** OFL-1.1 is allowed for font packages only. */
const FONT_PACKAGE = /^@fontsource(-variable)?\//;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @typedef {object} LicenseException
 * @property {string} package Package name.
 * @property {string} version Exact version.
 * @property {string} license The license the lockfile records.
 * @property {'production' | 'development'} tier The tier the exception covers.
 * @property {string} reason Why the exception is acceptable.
 * @property {string} added The date it was added, YYYY-MM-DD.
 */

/**
 * Says whether an SPDX expression is allowed: OR needs one allowed side, AND needs both,
 * and WITH or a malformed expression is never allowed.
 *
 * @param {string} expression An SPDX license expression.
 * @param {Set<string>} allowed Allowed identifiers.
 * @returns {boolean} True when allowed.
 */
export function expressionAllowed(expression, allowed) {
  const tokens = expression.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').trim().split(/\s+/);
  let position = 0;
  /** @returns {boolean} */
  function parseOr() {
    let result = parseAnd();
    while (tokens[position] === 'OR') {
      position += 1;
      const right = parseAnd();
      result = result || right;
    }
    return result;
  }
  /** @returns {boolean} */
  function parseAnd() {
    let result = parseAtom();
    while (tokens[position] === 'AND') {
      position += 1;
      const right = parseAtom();
      result = result && right;
    }
    return result;
  }
  /** @returns {boolean} */
  function parseAtom() {
    const token = tokens[position];
    position += 1;
    if (token === '(') {
      const inner = parseOr();
      if (tokens[position] !== ')') throw new Error('unbalanced parentheses');
      position += 1;
      return inner;
    }
    if (token === undefined || ['(', ')', 'AND', 'OR', 'WITH'].includes(token))
      throw new Error('malformed');
    if (tokens[position] === 'WITH') {
      position += 2;
      return false;
    }
    return allowed.has(token);
  }
  try {
    const result = parseOr();
    return position === tokens.length && result;
  } catch {
    return false;
  }
}

/**
 * Reads the license npm recorded: a string, or a legacy { type } object.
 *
 * @param {unknown} value The lockfile's license field.
 * @returns {string | null} The license, or null when missing.
 */
export function licenseText(value) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string'
  ) {
    return value.type;
  }
  return null;
}

/**
 * Checks every lockfile entry against its tier and the dated exceptions.
 *
 * @param {import('./lockfile-lint.mjs').Lockfile} lock The parsed root lockfile.
 * @param {{ exceptions?: LicenseException[] }} document The parsed license-exceptions.json.
 * @returns {string[]} Problems.
 */
export function licenseProblems(lock, document) {
  /** @type {string[]} */
  const problems = [];
  const exceptions = document.exceptions ?? [];
  for (const exception of exceptions) {
    const fields = [exception.package, exception.version, exception.license, exception.reason];
    const complete = fields.every((value) => typeof value === 'string' && value !== '');
    if (
      !complete ||
      !DATE.test(String(exception.added)) ||
      !['production', 'development'].includes(exception.tier)
    ) {
      problems.push(
        `license-exceptions.json: the entry for ${String(exception.package)} needs package, version, license, tier, reason and an added date (YYYY-MM-DD)`,
      );
    }
  }
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (entry.inBundle === true) problems.push(inBundleProblem(`license-check: ${key}`));
    if (entry.link === true) continue;
    const license = licenseText(entry.license);
    if (key === '' || !key.includes('node_modules/')) {
      if (license !== 'MIT')
        problems.push(
          `${key || 'package.json'}: Pitchkin's own packages are MIT (spec 13.1); found ${String(license)}`,
        );
      continue;
    }
    // An aliased package is installed under another name; its entry then holds its own.
    const name = entry.name ?? packageName(key);
    const tier = entry.dev === true ? 'development' : 'production';
    const allowed = tier === 'production' ? PRODUCTION_LICENSES : DEVELOPMENT_LICENSES;
    if (
      license !== null &&
      (expressionAllowed(license, allowed) || (license === 'OFL-1.1' && FONT_PACKAGE.test(name)))
    ) {
      continue;
    }
    const excepted = exceptions.some(
      (exception) =>
        exception.package === name &&
        exception.version === entry.version &&
        exception.license === String(license) &&
        (exception.tier === tier || exception.tier === 'production'),
    );
    if (!excepted) {
      problems.push(
        `${name}@${String(entry.version)}: license ${license ?? 'missing'} is not in the ${tier} tier; add a dated entry to license-exceptions.json or drop the package (spec 15.2)`,
      );
    }
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const document = JSON.parse(readFileSync(join(root, 'license-exceptions.json'), 'utf8'));
  report('license-check', licenseProblems(lock, document));
}
