// Test data uses example.com, example.org and example.net emails and no phone numbers (spec 12.11).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { listFiles, repoRoot } from './lib/git.mjs';
import { isText } from './lib/text.mjs';

const FIXTURE_PATH = /(^|\/)(test|tests|__tests__|testkit|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const ALLOWED_DOMAIN = /(^|\.)example\.(com|org|net)$/i;
const NOREPLY = /@users\.noreply\.github\.com$/i;
/** Service addresses tests need; none belongs to a person. */
const SERVICE_ADDRESSES = new Set([
  'git@github.com',
  'support@github.com',
  'noreply@github.com',
  'noreply@anthropic.com',
]);
/** Ten North American digits with nothing between them. */
const BARE = String.raw`[2-9]\d{2}[2-9]\d{6}`;
/** Words after which bare digits are read as a phone number. */
const PHONE_WORD = String.raw`\b(?:phone(?:[_ ]?(?:number|no))?|tel|call|mobile|sms)\b`;
const PHONES = [
  // With a country code and no separators.
  /\+\d{8,15}\b/g,
  // Bare digits are usually a hash, a limit or an id, so they count only as a whole quoted
  // string or after a phone word.
  new RegExp(`(?<=["'\`])${BARE}(?=["'\`])`, 'g'),
  new RegExp(`(?<=${PHONE_WORD}[^\\w\\n]{0,4})(?<!["'\`])${BARE}(?![\\w-]|\\.\\d)`, 'gi'),
  // An area code set apart from seven digits.
  /(?<![\w.+-])(?:\([2-9]\d{2}\) ?|[2-9]\d{2}-)[2-9]\d{6}(?![\w-]|\.\d)/g,
  // With separators.
  /\(?\b[2-9]\d{2}\)?[ .-]\d{3}[ .-]\d{4}\b/g,
  /\+\d{1,3}[ .-]\d{1,4}(?:[ .-]\d{2,5}){1,4}\b/g,
];

/**
 * Says whether a path holds test data.
 *
 * @param {string} path A repository path.
 * @returns {boolean} True for test folders, the test kit, e2e and test files.
 */
export function isFixturePath(path) {
  return FIXTURE_PATH.test(path);
}

/**
 * Fails real-looking emails and phone numbers in test data.
 *
 * @param {string} path The file's path, for messages.
 * @param {string} text The file's text.
 * @returns {string[]} Problems.
 */
export function fixtureProblems(path, text) {
  /** @type {string[]} */
  const problems = [];
  for (const match of text.matchAll(EMAIL)) {
    const address = match[0];
    const domain = address.slice(address.lastIndexOf('@') + 1);
    if (
      ALLOWED_DOMAIN.test(domain) ||
      NOREPLY.test(address) ||
      SERVICE_ADDRESSES.has(address.toLowerCase())
    )
      continue;
    problems.push(
      `${path}: email ${address}; test data uses example.com, example.org or example.net only`,
    );
  }
  for (const pattern of PHONES) {
    for (const match of text.matchAll(pattern)) {
      problems.push(`${path}: "${match[0]}" looks like a phone number; test data has none`);
    }
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  /** @type {string[]} */
  const problems = [];
  for (const path of listFiles(root).filter(isFixturePath)) {
    const bytes = readFileSync(join(root, path));
    if (isText(path, bytes)) problems.push(...fixtureProblems(path, bytes.toString('utf8')));
  }
  report('fixture-check', problems);
}
