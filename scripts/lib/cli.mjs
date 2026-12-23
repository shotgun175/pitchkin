// Command-line helpers shared by the repository scripts.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Says whether a module is the script Node was started with. The path is resolved through
 * junctions and symlinks, as Node does for import.meta.url; otherwise a check run through a
 * link would do nothing and exit 0.
 *
 * @param {string} moduleUrl The caller's import.meta.url.
 * @returns {boolean} True when the module runs as a command.
 */
export function isMain(moduleUrl) {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === moduleUrl;
  } catch {
    // The first argument is not a file, so no script was started.
    return false;
  }
}

/**
 * Makes text from a commit, a title or a body safe to print in a GitHub Actions log, where a line
 * that starts with "::", or holds "##[" anywhere, is a command to the runner.
 *
 * @param {string} text The text.
 * @returns {string} The text on one line, holding no such command.
 */
export function logLine(text) {
  return text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/^\s*::/, ': :')
    .replaceAll('##[', '# #[');
}

/**
 * Prints a check's problems and sets a failing exit code, or prints that it passed.
 *
 * @param {string} name The check's name.
 * @param {string[]} problems One line per problem.
 * @param {string} [note] Added to the ok line, to say what a pass does not cover.
 * @returns {void}
 */
export function report(name, problems, note = '') {
  if (problems.length === 0) {
    console.log(`${name}: ok${note}`);
    return;
  }
  for (const problem of problems) console.error(`${name}: ${logLine(problem)}`);
  console.error(`${name}: ${problems.length} problem(s)`);
  process.exitCode = 1;
}

/**
 * Reads a required environment variable, or stops with exit code 2.
 *
 * @param {string} name The variable's name.
 * @returns {string} Its value.
 */
export function requireEnv(name) {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`missing environment variable ${name}`);
    process.exit(2);
  }
  return value;
}
