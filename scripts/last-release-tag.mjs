// The last release tag (spec 13.6): the highest vX.Y.Z, or nothing before the first release. The
// compat job and 1c's expand-only and append-only checks compare with it; with no tag they pass and
// say "no v* tag yet" (plan 1b settles 18.6 this way).
import { isMain } from './lib/cli.mjs';
import { git, repoRoot } from './lib/git.mjs';
import { compareVersions } from './lockfile-lint.mjs';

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

if (isMain(import.meta.url)) {
  const tag = lastReleaseTag(git(['tag', '--list', 'v*'], repoRoot()).split('\n'));
  if (tag !== null) console.log(tag);
}
