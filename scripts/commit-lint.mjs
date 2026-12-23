// Conventional Commits 1.0.0 on branch commits (spec 12.8, 13.4): blocking for the owner's commits,
// advisory for outside contributors, whose branch commit text the squash drops anyway.
import { isMain, logLine, requireEnv } from './lib/cli.mjs';
import { commitsBetween, repoRoot } from './lib/git.mjs';
import { findAttribution, findDashes } from './lib/text.mjs';

/** The commit types the commit-msg skill drafts. */
export const TYPES = [
  'build',
  'chore',
  'ci',
  'docs',
  'feat',
  'fix',
  'perf',
  'refactor',
  'revert',
  'style',
  'test',
];
const HEADER = /^([a-z]+)(\([a-z0-9][a-z0-9./-]*\))?(!)?: (\S.*)$/;

/**
 * Lints one commit message.
 *
 * @param {string} message The full message.
 * @returns {string[]} Problems.
 */
export function commitProblems(message) {
  /** @type {string[]} */
  const problems = [];
  const lines = message.replace(/\r\n/g, '\n').split('\n');
  const subject = lines[0] ?? '';
  const header = HEADER.exec(subject);
  if (header === null) {
    problems.push(`subject "${subject}" is not "type(scope): description"`);
  } else if (!TYPES.includes(header[1] ?? '')) {
    problems.push(`type "${header[1]}" is not one of ${TYPES.join(', ')}`);
  }
  if (lines.length > 1 && lines[1] !== '')
    problems.push('leave one blank line between the subject and the body');
  for (const hit of findDashes(message)) problems.push(`line ${hit.line}: ${hit.what}`);
  for (const found of findAttribution(message)) problems.push(`tool attribution: ${found}`);
  return problems;
}

/**
 * Says whether an email is the repository owner's GitHub noreply address.
 *
 * @param {string} email A commit author's email.
 * @param {string} owner The owner's login.
 * @returns {boolean} True for ID+login@users.noreply.github.com or login@users.noreply.github.com.
 */
export function isOwnerEmail(email, owner) {
  const address = email.toLowerCase();
  const login = owner.toLowerCase();
  const domain = '@users.noreply.github.com';
  return (
    address === `${login}${domain}` ||
    (/^\d+\+/.test(address) && address.endsWith(`+${login}${domain}`))
  );
}

if (isMain(import.meta.url)) {
  const owner = requireEnv('REPO_OWNER');
  let blocking = 0;
  for (const commit of commitsBetween(requireEnv('BASE_SHA'), requireEnv('HEAD_SHA'), repoRoot())) {
    const problems = commitProblems(commit.message);
    const own = isOwnerEmail(commit.authorEmail, owner);
    for (const problem of problems) {
      const line = `${commit.sha.slice(0, 12)}: ${logLine(problem)}`;
      if (own) console.error(`commit-lint: ${line}`);
      // In a command's text GitHub decodes %0A and the like, so a percent sign is escaped.
      else console.log(`::warning title=commit-lint (advisory)::${line.replaceAll('%', '%25')}`);
    }
    if (own) blocking += problems.length;
  }
  if (blocking > 0) process.exitCode = 1;
  else console.log('commit-lint: ok');
}
