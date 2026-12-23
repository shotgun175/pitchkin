// Command-line helpers shared by the repository scripts.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Says whether a module is the script Node was started with.
 *
 * @param {string} moduleUrl The caller's import.meta.url.
 * @returns {boolean} True when the module runs as a command.
 */
export function isMain(moduleUrl) {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === moduleUrl;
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
  for (const problem of problems) console.error(`${name}: ${problem}`);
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
