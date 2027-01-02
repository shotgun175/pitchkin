// The TypeScript config that SvelteKit writes for the app, which git ignores and npm removes.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * Has SvelteKit write its config when it is not there. The app's tsconfig.json builds on it, and Vite reads
 * that one for every source file of the app, so without it no test that imports one can start.
 *
 * @param {string} root The repository root.
 * @returns {void}
 */
export function ensureAppConfig(root) {
  const app = join(root, 'apps', 'web');
  if (existsSync(join(app, 'node_modules', '$app', 'tsconfig.json'))) return;
  const kit = createRequire(join(app, 'package.json')).resolve('@sveltejs/kit/package.json');
  execFileSync(process.execPath, [join(dirname(kit), 'svelte-kit.js'), 'sync'], {
    cwd: app,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}
