// The release comparisons of spec 10.10 and 12.4: since the last v* tag the schema only grew
// (expand-only), apart from what a new contract file drops, and no released migration changed
// (frozen). Before the first tag nothing is released, so there is nothing to compare with. Apart
// from releases, a migration on main is frozen once the staging database has applied it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { git, readAtRef, repoRoot } from './lib/git.mjs';
import { filesAtRef, releaseTag, requireHistory, summary } from './lib/release.mjs';
import { droppedBy, expandOnlyBetween, sectionsOf, SNAPSHOT_PATH } from './lib/schema.mjs';
import { migrationFiles } from './lib/sql.mjs';
import { D1_FACTS_PATH, MIGRATION_SETS } from './migration-lint.mjs';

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
 * Lists the migration files of a commit or tag.
 *
 * @param {string} ref The commit or tag.
 * @param {string} root The repository root.
 * @returns {string[]} Their paths.
 */
function migrationsAt(ref, root) {
  return filesAtRef(ref, MIGRATIONS, root).filter((path) => path.endsWith('.sql'));
}

/**
 * Reads files of the working tree.
 *
 * @param {string[]} paths Paths relative to the root.
 * @param {string} root The repository root.
 * @returns {Map<string, string | null>} Each path's text now, null when the file is gone.
 */
function textsNow(paths, root) {
  return new Map(
    paths.map((path) => [
      path,
      existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null,
    ]),
  );
}

/**
 * Finds the commit of main that this checkout builds on: where it left origin/main, which for the
 * merge commit of a pull request is main as it was merged. On main itself it is the commit before.
 *
 * @param {string} root The repository root.
 * @returns {string | null} The commit's id, or null at the first commit of all.
 */
function mainBase(root) {
  const main = 'refs/remotes/origin/main';
  if (git(['for-each-ref', '--format=%(refname)', main], root).trim() === '') {
    throw new Error(
      `this clone has no origin/main, so its migrations cannot be compared with those of main; run git fetch origin main:${main} and run it again`,
    );
  }
  const [head = '', parent = null] = git(['rev-list', '--parents', '-n', '1', 'HEAD'], root)
    .trim()
    .split(' ');
  const base = git(['merge-base', main, 'HEAD'], root).trim();
  return base === head ? parent : base;
}

/**
 * The staging rule: once the staging database has applied the migrations of main, no migration file
 * on main changes or goes, because D1 records a file by its name and never runs it again. The
 * recorded fact never goes back to false. Throws in a clone that cannot tell what main holds.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function stagingProblems(root) {
  requireHistory(root);
  const applied = JSON.parse(readFileSync(join(root, D1_FACTS_PATH), 'utf8')).stagingApplied;
  if (typeof applied !== 'boolean')
    throw new Error(`${D1_FACTS_PATH}: stagingApplied must be true or false`);
  const base = mainBase(root);
  const factsBefore = base === null ? null : readAtRef(base, D1_FACTS_PATH, root);
  const appliedBefore = factsBefore !== null && JSON.parse(factsBefore).stagingApplied === true;
  if (!applied && !appliedBefore) {
    summary(
      `migration-check: staging has applied no migration yet (stagingApplied in ${D1_FACTS_PATH}), so migrations that are not released may still change`,
    );
    return [];
  }
  if (base === null) return [];
  const at = `${base.slice(0, 12)} on main`;
  /** @type {string[]} */
  const problems = [];
  if (!applied) {
    problems.push(
      `${D1_FACTS_PATH}: stagingApplied is true at ${at} and stays true, because staging cannot take a migration back`,
    );
  }
  const paths = migrationsAt(base, root);
  for (const [path, now] of textsNow(paths, root)) {
    if (now === null) {
      problems.push(
        `${path} is at ${at} and gone here; the staging database has applied it, so put it back and add a new migration instead (spec 10.10)`,
      );
    } else if (now !== readAtRef(base, path, root)) {
      problems.push(
        `${path} changed since ${at}; the staging database has applied it and never runs a file twice, so put it back and add a new migration instead (spec 10.10)`,
      );
    }
  }
  if (problems.length === 0)
    summary(`migration-check: the ${paths.length} migration(s) at ${at} are unchanged`);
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
  const paths = migrationsAt(tag, root);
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
  problems.push(...frozenProblems(tag, released, textsNow(paths, root)));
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
    const root = repoRoot();
    problems = [...releaseProblems(root), ...stagingProblems(root)];
  } catch (error) {
    problems = [error instanceof Error ? error.message : String(error)];
  }
  report('migration-check', problems);
}
