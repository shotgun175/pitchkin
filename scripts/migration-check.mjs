// The release comparisons of spec 10.10 and 12.4: since the last v* tag the schema only grew
// (expand-only), apart from what a new contract file drops, and no released migration changed
// (frozen). Before the first tag nothing is
// released, so there is nothing to compare with (plan 1b settles 18.6 this way).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { readAtRef, repoRoot } from './lib/git.mjs';
import { filesAtRef, releaseTag, summary } from './lib/release.mjs';
import { droppedBy, expandOnlyBetween, sectionsOf, SNAPSHOT_PATH } from './lib/schema.mjs';
import { migrationFiles } from './lib/sql.mjs';
import { MIGRATION_SETS } from './migration-lint.mjs';

/** The folder that holds every migration set. */
const MIGRATIONS = 'packages/db/migrations';

/**
 * The frozen rule: every migration file a release shipped is still there, byte for byte.
 *
 * @param {string} tag The release tag, for messages.
 * @param {Map<string, string>} released Each released file's path and text at the tag.
 * @param {Map<string, string | null>} current The same paths' text now, null when the file is gone.
 * @returns {string[]} Problems.
 */
export function frozenProblems(tag, released, current) {
  /** @type {string[]} */
  const problems = [];
  for (const [path, text] of released) {
    const now = current.get(path) ?? null;
    if (now === null) {
      problems.push(
        `${path} was released in ${tag} and is gone; released migrations are frozen (spec 10.10)`,
      );
    } else if (now !== text) {
      problems.push(
        `${path} changed since ${tag}; released migrations are frozen, so add a new migration instead (spec 10.10)`,
      );
    }
  }
  return problems;
}

/**
 * Lists what the contract files added since a release drop, by migration set.
 *
 * @param {string} root The repository root.
 * @param {string[]} released The paths of the migrations that the release holds.
 * @returns {Map<string, Set<string>>} What each set may lose (droppedBy).
 */
function newDrops(root, released) {
  return new Map(
    MIGRATION_SETS.map((set) => {
      const added = migrationFiles(root, set).filter(
        (file) => file.name.endsWith('_contract.sql') && !released.includes(file.path),
      );
      return [set, droppedBy(added.map((file) => file.text))];
    }),
  );
}

/**
 * Compares the repository with its last release: the snapshot only grew, apart from what a new
 * contract file drops, and the released migrations are unchanged. Throws in a clone that cannot
 * tell what was released (scripts/lib/release.mjs).
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function releaseProblems(root) {
  const tag = releaseTag(root);
  if (tag === null) {
    summary('migration-check: no v* tag yet, so there is no released schema to compare with');
    return [];
  }
  /** @type {string[]} */
  const problems = [];
  const before = readAtRef(tag, SNAPSHOT_PATH, root);
  const paths = filesAtRef(tag, MIGRATIONS, root).filter((path) => path.endsWith('.sql'));
  const listed = sectionsOf(before ?? '');
  const unlisted = [...new Set(paths.map((path) => path.split('/').at(-2) ?? ''))].filter(
    (set) => (listed.get(set) ?? []).length === 0,
  );
  const snapshotFile = join(root, SNAPSHOT_PATH);
  if (unlisted.length > 0) {
    problems.push(
      `${tag} holds ${unlisted.join(' and ')} migrations, but its ${SNAPSHOT_PATH} does not list their tables, so the expand-only check has nothing to compare with (spec 10.10)`,
    );
  } else if (before === null) {
    summary(
      `migration-check: ${tag} has no ${SNAPSHOT_PATH}, so the expand-only check starts with the next release`,
    );
  } else if (!existsSync(snapshotFile)) {
    problems.push(`${SNAPSHOT_PATH} is missing; run npm run db:snapshot and commit it (spec 12.4)`);
  } else {
    const after = readFileSync(snapshotFile, 'utf8');
    problems.push(
      ...expandOnlyBetween(before, after, newDrops(root, paths)).map(
        (problem) => `against ${tag}: ${problem}`,
      ),
    );
  }
  const released = new Map(paths.map((path) => [path, readAtRef(tag, path, root) ?? '']));
  const current = new Map(
    paths.map((path) => [
      path,
      existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null,
    ]),
  );
  problems.push(...frozenProblems(tag, released, current));
  if (problems.length === 0 && before !== null) {
    summary(
      `migration-check: against ${tag} the schema lost nothing but what new contract files drop, and ${paths.length} released migration(s) are unchanged`,
    );
  }
  return problems;
}

if (isMain(import.meta.url)) {
  /** @type {string[]} */
  let problems;
  try {
    problems = releaseProblems(repoRoot());
  } catch (error) {
    problems = [error instanceof Error ? error.message : String(error)];
  }
  report('migration-check', problems);
}
