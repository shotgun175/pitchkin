// The DCO check (spec 12.8, 13.2, T14): every commit that `git rev-list --no-merges base..head`
// lists carries a Signed-off-by line matching its author, as the DCO app checks.
import { isMain, report, requireEnv } from './lib/cli.mjs';
import { commitsBetween, repoRoot } from './lib/git.mjs';

/** Dependabot's author email; its sign-off names support@github.com instead, so it is exempted by login. */
export const DEPENDABOT_EMAIL = '49699333+dependabot[bot]@users.noreply.github.com';

/** How to fix a missing sign-off. */
export const FIX =
  'Fix: git rebase --signoff <base branch>, then git push --force-with-lease. npm run setup installs a hook that signs off every new commit.';

/**
 * Returns every Signed-off-by trailer in a message.
 *
 * @param {string} message A commit message.
 * @returns {{ name: string, email: string }[]} The sign-offs.
 */
export function signoffs(message) {
  return [...message.matchAll(/^Signed-off-by:\s*(.+?)\s*<([^<>\s]+)>\s*$/gim)].map((match) => ({
    name: match[1] ?? '',
    email: match[2] ?? '',
  }));
}

/**
 * Checks one commit's sign-off.
 *
 * @param {import('./lib/git.mjs').Commit} commit The commit.
 * @param {string} prAuthor The pull request author's login, which GitHub authenticates.
 * @returns {string | null} A problem, or null when the commit is signed off.
 */
export function dcoProblem(commit, prAuthor) {
  const email = commit.authorEmail.toLowerCase();
  if (prAuthor === 'dependabot[bot]' && email === DEPENDABOT_EMAIL) return null;
  const name = commit.authorName.trim().toLowerCase();
  const signed = signoffs(commit.message).some(
    (signoff) =>
      signoff.email.toLowerCase() === email && signoff.name.trim().toLowerCase() === name,
  );
  return signed
    ? null
    : `${commit.sha.slice(0, 12)} has no "Signed-off-by: ${commit.authorName} <${commit.authorEmail}>" line`;
}

if (isMain(import.meta.url)) {
  const base = requireEnv('BASE_SHA');
  const head = requireEnv('HEAD_SHA');
  const author = requireEnv('PR_AUTHOR');
  const problems = commitsBetween(base, head, repoRoot()).flatMap(
    (commit) => dcoProblem(commit, author) ?? [],
  );
  if (problems.length > 0) problems.push(FIX);
  report('dco', problems);
}
