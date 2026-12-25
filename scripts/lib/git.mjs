// Runs git for the repository scripts without a shell, so paths with spaces stay intact (spec 13.3).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Runs git and returns its standard output.
 *
 * @param {string[]} args Arguments for git, passed without a shell.
 * @param {string} [cwd] Working directory; the current one when omitted.
 * @param {{ input?: string, env?: NodeJS.ProcessEnv }} [options] Standard input and environment.
 * @returns {string} Standard output as UTF-8 text.
 */
export function git(args, cwd = process.cwd(), options = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    input: options.input,
    env: options.env ?? process.env,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/**
 * Returns the repository's top-level folder.
 *
 * @param {string} [cwd] Any folder inside the repository.
 * @returns {string} The absolute path.
 */
export function repoRoot(cwd = process.cwd()) {
  return git(['rev-parse', '--show-toplevel'], cwd).trim();
}

/**
 * Returns the repository these scripts are part of, wherever they are started. It is for a script that
 * writes keys, or works on databases and Workers: started from another repository, it must not take that
 * one for its own.
 *
 * @returns {string} The absolute path.
 */
export function ownRoot() {
  return resolve(import.meta.dirname, '..', '..');
}

/**
 * Lists tracked files and new files that are not ignored, skipping files deleted from the working tree.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Paths relative to the root, with forward slashes.
 */
export function listFiles(root) {
  const paths = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root)
    .split('\0')
    .filter((path) => path !== '' && existsSync(join(root, path)));
  return [...new Set(paths)];
}

/**
 * Reads a file as it is at a commit. Throws when git fails, for example on an unknown commit, so
 * that a failure never reads as a missing file.
 *
 * @param {string} ref A commit, branch or tag.
 * @param {string} path Path relative to the root.
 * @param {string} root The repository root.
 * @returns {string | null} The file's text, or null when it does not exist there.
 */
export function readAtRef(ref, path, root) {
  if (git(['ls-tree', '--name-only', '-z', ref, '--', path], root) === '') return null;
  return git(['show', `${ref}:${path}`], root);
}

/**
 * @typedef {object} Commit
 * @property {string} sha The commit id.
 * @property {string} authorName The author's name.
 * @property {string} authorEmail The author's email.
 * @property {string} message The full message, ending with one newline.
 */

/**
 * Lists the non-merge commits reachable from head and not from base, oldest first.
 *
 * @param {string} base The base commit.
 * @param {string} head The head commit.
 * @param {string} root The repository root.
 * @returns {Commit[]} The commits.
 */
export function commitsBetween(base, head, root) {
  const shas = git(['rev-list', '--no-merges', '--reverse', `${base}..${head}`], root)
    .split('\n')
    .filter((line) => line !== '');
  return shas.map((sha) => {
    const [authorName = '', authorEmail = '', message = ''] = git(
      ['show', '-s', '--format=%an%x00%ae%x00%B', sha],
      root,
    ).split('\0');
    return { sha, authorName, authorEmail, message: `${message.trimEnd()}\n` };
  });
}
