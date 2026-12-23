// Writes packages/db/schema.snapshot.sql from the migrations, or with --check fails when the tracked
// file differs from what the migrations build (spec 12.4).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';
import { SNAPSHOT_PATH, snapshotOf } from './lib/schema.mjs';
import { migrationFiles } from './lib/sql.mjs';
import { MIGRATION_SETS } from './migration-lint.mjs';

/**
 * Builds the snapshot of every migration set that has files (receipts has none until receipt storage is built).
 *
 * @param {string} root The repository root.
 * @returns {string} The snapshot text.
 */
export function buildSnapshot(root) {
  const sets = MIGRATION_SETS.map((set) => ({
    set,
    texts: migrationFiles(root, set).map((file) => file.text),
  }));
  return snapshotOf(sets.filter((entry) => entry.texts.length > 0));
}

/**
 * Compares the tracked snapshot with what the migrations build.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function snapshotProblems(root) {
  const file = join(root, SNAPSHOT_PATH);
  if (!existsSync(file))
    return [`${SNAPSHOT_PATH} is missing; run npm run db:snapshot and commit it (spec 12.4)`];
  if (readFileSync(file, 'utf8') === buildSnapshot(root)) return [];
  return [
    `${SNAPSHOT_PATH} differs from what the migrations build; run npm run db:snapshot and commit it (spec 12.4)`,
  ];
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  if (process.argv.includes('--check')) {
    report('db-snapshot', snapshotProblems(root));
  } else {
    writeFileSync(join(root, SNAPSHOT_PATH), buildSnapshot(root));
    console.log(`db-snapshot: wrote ${SNAPSHOT_PATH}`);
  }
}
