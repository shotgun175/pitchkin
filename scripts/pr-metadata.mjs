// Pull request metadata (spec 12.8): a plain-language title with no type prefix, at most 72
// characters, no trailing period, no invisible characters and no [skip ci]; no tool or AI
// attribution in the title, body or commits; Co-authored-by names people only; no em or en dashes.
import { TYPES } from './commit-lint.mjs';
import { isMain, report, requireEnv } from './lib/cli.mjs';
import { commitsBetween, repoRoot } from './lib/git.mjs';
import { findAttribution, findDashes, nonPersonCoAuthors } from './lib/text.mjs';

/** A type prefix, also with spaces, or with the ratio sign or modifier colon that look like ":". */
const TYPE_PREFIX = new RegExp(
  `^(${TYPES.join('|')})\\s*(\\([^)]*\\))?\\s*!?\\s*[:\\u2236\\uA789]`,
  'i',
);
/** The markers that make GitHub skip the workflows of a push whose commit message holds one. */
const SKIP_MARKER = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]/i;
const DEPENDABOT = 'dependabot[bot]';
/** Control, zero-width and direction-changing characters, and the line breaks of Unicode. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
/** The zero-width joiner between two emoji, which makes them one, as in a person at a laptop. */
const EMOJI_JOINER =
  /(?<=\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)\u200D(?=\p{Extended_Pictographic})/gu;

/**
 * Lints a pull request title, which becomes the squash commit's subject on main. Dependabot writes
 * its own titles, so they may be long.
 *
 * @param {string} title The title.
 * @param {string} [author] The pull request author's login.
 * @returns {string[]} Problems.
 */
export function titleProblems(title, author = '') {
  /** @type {string[]} */
  const problems = [];
  const trimmed = title.trim();
  const length = [...trimmed].length;
  if (trimmed === '') problems.push('the title is empty');
  if (length > 72 && author !== DEPENDABOT)
    problems.push(`the title has ${length} characters; keep it to 72`);
  if (trimmed.endsWith('.')) problems.push('the title ends with a period');
  // NFKC turns full-width and small forms into plain letters and colons.
  if (TYPE_PREFIX.test(trimmed.normalize('NFKC')))
    problems.push(
      'the title starts with a type prefix such as "feat:"; write it in plain language',
    );
  const marker = SKIP_MARKER.exec(trimmed)?.[0];
  if (marker !== undefined)
    problems.push(`the title holds ${marker}, which makes GitHub skip the checks on main`);
  for (const [char] of title.replace(EMOJI_JOINER, '').matchAll(INVISIBLE)) {
    const hex = (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
    problems.push(`the title has the invisible character U+${hex}`);
  }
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
  if (author === DEPENDABOT) return [];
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
    ...titleProblems(requireEnv('PR_TITLE'), author),
    ...bodyProblems(process.env['PR_BODY'] ?? '', author),
    ...commitsBetween(requireEnv('BASE_SHA'), requireEnv('HEAD_SHA'), repoRoot()).flatMap(
      commitTextProblems,
    ),
  ]);
}
