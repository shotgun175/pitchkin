// Serves a finished build of the app on this computer, with the headers of its _headers file. It has no
// Worker behind it, so it is for looking at screens and proves nothing about the whole.
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { assetOf } from '../e2e/assets.ts';
import { isMain } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';

const PORT = 4173;

/**
 * Serves a build.
 *
 * @param {string} folder The build.
 * @param {number} port The port; 0 takes a free one.
 * @returns {Promise<import('node:http').Server>} The server, once it answers.
 */
export async function preview(folder, port) {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').replace(/[?#].*$/s, '');
    if (path.startsWith('/api/')) {
      response.writeHead(404).end();
      return;
    }
    const { headers, body } = assetOf(folder, path);
    response.writeHead(200, headers).end(body);
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, 'localhost', () => done(server));
  });
}

if (isMain(import.meta.url)) {
  const name = process.argv[2] ?? 'build';
  const folder = join(ownRoot(), 'apps', 'web', name);
  if (!['build', 'build-e2e'].includes(name) || !existsSync(join(folder, 'index.html'))) {
    console.error(
      'usage: npm run preview:app [-- build|build-e2e], after npm run build or build:e2e',
    );
    process.exitCode = 1;
  } else {
    await preview(folder, PORT);
    console.log(`The build answers at http://localhost:${PORT}. Ctrl+C stops it.`);
  }
}
