// npm run setup (spec 13.2, T14; plan 1b settles what it does for 18.6): connects the tracked hooks
// and reports what else to set. It changes nothing but core.hooksPath and the hook's mode.
import { chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { git, repoRoot } from './lib/git.mjs';

export const HOOK = '.githooks/prepare-commit-msg';

/**
 * Connects the hooks and returns notes for the person running setup.
 *
 * @param {string} root The repository root.
 * @param {{ platform?: string, nodeVersion?: string }} [runtime] The platform and Node version; tests override them.
 * @returns {string[]} Notes to print.
 */
export function setup(root, runtime = {}) {
  const platform = runtime.platform ?? process.platform;
  const nodeVersion = runtime.nodeVersion ?? process.versions.node;
  git(['config', '--local', 'core.hooksPath', '.githooks'], root);
  if (platform !== 'win32') chmodSync(join(root, HOOK), 0o755);
  const notes = [
    'core.hooksPath is .githooks: the prepare-commit-msg hook adds your Signed-off-by line to every commit.',
  ];
  const wanted = readFileSync(join(root, '.nvmrc'), 'utf8').trim();
  const major = nodeVersion.split('.')[0] ?? '';
  if (major !== wanted)
    notes.push(`Node ${nodeVersion} is running; this repository uses Node ${wanted} (.nvmrc).`);
  let email;
  try {
    email = git(['config', '--local', 'user.email'], root).trim();
  } catch {
    email = '';
  }
  if (!/@users\.noreply\.github\.com$/i.test(email)) {
    notes.push(
      'Tip: give this repository a GitHub noreply address: git config user.email "ID+username@users.noreply.github.com"',
    );
  }
  return notes;
}

if (isMain(import.meta.url)) {
  for (const note of setup(repoRoot())) console.log(note);
}
