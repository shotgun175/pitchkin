// npm run setup (spec 13.2, T14): copies the sign-off hook into this clone's own hooks folder and
// reports what else to set. core.hooksPath never points at the tracked folder: git would then run
// any hook that a checked-out branch adds to it.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { git, repoRoot } from './lib/git.mjs';

export const HOOK = '.githooks/prepare-commit-msg';
/** The line that tells an older copy of this hook from a hook of the person's own. */
const MARKER = "# Pitchkin's sign-off hook, installed by npm run setup";

/**
 * Copies the hook into the hooks folder that every worktree of this clone shares.
 *
 * @param {string} root The repository root.
 * @returns {void}
 * @throws {Error} When something else is already there.
 */
function installHook(root) {
  const hooks = join(resolve(root, git(['rev-parse', '--git-common-dir'], root).trim()), 'hooks');
  const target = join(hooks, 'prepare-commit-msg');
  const wanted = readFileSync(join(root, HOOK), 'utf8');
  const there = lstatSync(target, { throwIfNoEntry: false });
  // A link is not ours either: writing through it would change the file it points to.
  const current = there?.isFile() ? readFileSync(target, 'utf8') : '';
  if (there && !current.includes(MARKER))
    throw new Error(
      `${target} is not Pitchkin's hook, so it was left as it is. Sign off with git commit -s, or move that hook away and run npm run setup again.`,
    );
  if (current !== wanted) {
    mkdirSync(hooks, { recursive: true });
    writeFileSync(target, wanted);
  }
  // Windows has no such mode and ignores this.
  chmodSync(target, 0o755);
}

/**
 * Describes what core.hooksPath means for the installed hook.
 *
 * @param {string} root The repository root.
 * @returns {string} A note for the person running setup.
 */
function hookNote(root) {
  const [scope = '', path = ''] = git(
    ['config', '--show-scope', '--default', '', '--get', 'core.hooksPath'],
    root,
  )
    .trim()
    .split('\t');
  if (path === '')
    return 'The prepare-commit-msg hook is installed: it adds your Signed-off-by line to every commit.';
  // The folder git really uses: the setting may be relative, absolute or start with ~.
  const used = resolve(root, git(['rev-parse', '--git-path', 'hooks'], root).trim());
  const tracked = realpathSync.native(dirname(join(root, HOOK)));
  if (existsSync(used) && realpathSync.native(used) === tracked) {
    // The "command" scope is the environment, which no git config command changes.
    const fix =
      scope === 'command'
        ? 'Unset the GIT_CONFIG_* variables that set it'
        : `Unset it: git config --${scope} --unset-all core.hooksPath`;
    return `core.hooksPath is ${path}, the tracked folder, so git runs any hook that a checked-out branch adds there. ${fix}`;
  }
  return `core.hooksPath is ${path}, so git does not run the hook that setup installed; sign off with git commit -s.`;
}

/**
 * Installs the hook and returns notes for the person running setup.
 *
 * @param {string} root The repository root.
 * @param {{ nodeVersion?: string }} [runtime] The Node version; tests override it.
 * @returns {string[]} Notes to print.
 */
export function setup(root, runtime = {}) {
  const nodeVersion = runtime.nodeVersion ?? process.versions.node;
  const local = git(['config', '--local', '--default', '', '--get', 'core.hooksPath'], root).trim();
  // An earlier setup set this; it goes first, so that it is gone even when the copy stops.
  if (local === '.githooks') git(['config', '--local', '--unset-all', 'core.hooksPath'], root);
  installHook(root);
  const notes = [hookNote(root)];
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
  try {
    for (const note of setup(repoRoot())) console.log(note);
  } catch (error) {
    console.error(`setup: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
