// Fails on em dashes, en dashes and their lookalikes in any tracked or new file (spec 15.3.1).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { listFiles, repoRoot } from './lib/git.mjs';
import { findDashes, isText, isUtf8Text } from './lib/text.mjs';

/**
 * Scans files for forbidden dashes.
 *
 * @param {string} root The folder the paths are relative to.
 * @param {string[]} paths The files to scan.
 * @returns {string[]} One problem per hit.
 */
export function dashProblems(root, paths) {
  /** @type {string[]} */
  const problems = [];
  for (const path of paths) {
    const bytes = readFileSync(join(root, path));
    if (!isText(path, bytes)) continue;
    if (!isUtf8Text(bytes)) {
      problems.push(`${path}: not valid UTF-8, so dashes cannot be checked; save it as UTF-8`);
      continue;
    }
    for (const hit of findDashes(bytes.toString('utf8'))) {
      problems.push(
        `${path}:${hit.line}:${hit.column}: ${hit.what}; use a comma, colon, period, parentheses or a plain hyphen`,
      );
    }
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  report('dash-check', dashProblems(root, listFiles(root)));
}
