// Pull request metadata (spec 12.8): a plain-language title with no type prefix, at most 72
// characters and no trailing period; no tool or AI attribution in the title, body or commits;
// Co-authored-by names people only; no em or en dashes.
import { TYPES } from './commit-lint.mjs';
import { isMain, report, requireEnv } from './lib/cli.mjs';
import { commitsBetween, repoRoot } from './lib/git.mjs';
import { findAttribution, findDashes, nonPersonCoAuthors } from './lib/text.mjs';

const TYPE_PREFIX = new RegExp(`^(${TYPES.join('|')})(\\([^)]*\\))?!?:`, 'i');

/**
 * Lints a pull request title, which becomes the squash commit's subject on main.
 *
 * @param {string} title The title.
 * @returns {string[]} Problems.
 */
export function titleProblems(title) {
  /** @type {string[]} */
  const problems = [];
  const trimmed = title.trim();
  const length = [...trimmed].length;
  if (trimmed === '') problems.push('the title is empty');
  if (length > 72) problems.push(`the title has ${length} characters; keep it to 72`);
  if (trimmed.endsWith('.')) problems.push('the title ends with a period');
  if (TYPE_PREFIX.test(trimmed))
    problems.push(
      'the title starts with a type prefix such as "feat:"; write it in plain language',
    );
  for (const hit of findDashes(trimmed)) problems.push(`the title has ${hit.what}`);
  for (const found of findAttribution(trimmed))
    problems.push(`the title carries tool attribution: ${found}`);
  return problems;
}

/**
 * Lints a pull request body. Dependabot's generated body quotes upstream text and never lands on main.
 *
 * @param {string} body The body, possibly empty.
 * @param {string} author The pull request author's login.
 * @returns {string[]} Problems.
 */
export function bodyProblems(body, author) {
  if (author === 'dependabot[bot]') return [];
  return [
    ...findAttribution(body).map((found) => `the body carries tool attribution: ${found}`),
    ...findDashes(body).map((hit) => `the body has ${hit.what} on line ${hit.line}`),
    ...nonPersonCoAuthors(body).map((line) => `the body names a tool as co-author: ${line}`),
  ];
}

/**
 * Lints one commit message for attribution and tool co-authors.
 *
 * @param {import('./lib/git.mjs').Commit} commit The commit.
 * @returns {string[]} Problems.
 */
export function commitTextProblems(commit) {
  const sha = commit.sha.slice(0, 12);
  return [
    ...findAttribution(commit.message).map((found) => `${sha}: tool attribution: ${found}`),
    ...nonPersonCoAuthors(commit.message).map(
      (line) => `${sha}: ${line}; Co-authored-by names people only`,
    ),
  ];
}

if (isMain(import.meta.url)) {
  const author = requireEnv('PR_AUTHOR');
  report('pr-metadata', [
    ...titleProblems(requireEnv('PR_TITLE')),
    ...bodyProblems(process.env['PR_BODY'] ?? '', author),
    ...commitsBetween(requireEnv('BASE_SHA'), requireEnv('HEAD_SHA'), repoRoot()).flatMap(
      commitTextProblems,
    ),
  ]);
}
