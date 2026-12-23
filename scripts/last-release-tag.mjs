// Prints the last release tag (spec 13.6): the highest vX.Y.Z, or nothing before the first release.
// The compat job compares with it. A clone that cannot tell what was released (shallow, or without
// tags after the first release) is an error, never "no release": see scripts/lib/release.mjs.
import { isMain } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';
import { releaseTag } from './lib/release.mjs';

if (isMain(import.meta.url)) {
  try {
    const tag = releaseTag(repoRoot());
    if (tag !== null) console.log(tag);
  } catch (error) {
    console.error(`last-release-tag: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
