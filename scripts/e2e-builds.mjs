// Builds the app for the end-to-end tests: the one that the stack serves, last of all, and before it those
// that e2e/two-builds.ts puts in its place, for the way from one version to the next. To look at one screen
// the first is enough: node scripts/app-build.mjs --env e2e
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { appBuild } from './app-build.mjs';
import { isMain } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';

/** Where app-build.mjs puts every build of this kind. */
const FOLDER = 'build-e2e';
/** The builds in order: what each is asked for, and the folder that it goes to. */
const BUILDS = [
  { folder: 'build-e2e-kill', args: ['--build-id', 'e2e-kill', '--kill-switch'] },
  { folder: 'build-e2e-b', args: ['--build-id', 'e2e-b'] },
  { folder: FOLDER, args: ['--build-id', 'e2e-a'] },
];

/**
 * Makes the builds, and stops at the first one that fails.
 *
 * @param {{ root?: string, build?: (argv: string[]) => Promise<number> }} [parts] Another repository and
 *   what builds the app there, for a test.
 * @returns {Promise<number>} The exit code.
 */
export async function e2eBuilds({ root = ownRoot(), build = appBuild } = {}) {
  const web = join(root, 'apps', 'web');
  // A build that fails must not leave an older one behind that a test could take for it.
  for (const { folder } of BUILDS)
    rmSync(join(web, folder), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  for (const { folder, args } of BUILDS) {
    const code = await build(['--env', 'e2e', ...args]);
    if (code !== 0) return code;
    if (folder !== FOLDER) cpSync(join(web, FOLDER), join(web, folder), { recursive: true });
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await e2eBuilds();
