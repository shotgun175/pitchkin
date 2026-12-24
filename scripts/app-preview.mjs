// Serves a finished build of the app on this computer, with the headers of its _headers file. It has no
// Worker behind it, so it is for looking at screens and proves nothing about the whole.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';

const PORT = 4173;
/** @type {Record<string, string>} */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/** @typedef {{ path: string, remove: string[], set: [string, string][] }} Rule One path of a _headers file. */

/**
 * Reads a _headers file.
 *
 * @param {string} text Its text.
 * @returns {Rule[]} The rules, in order.
 */
export function readHeaders(text) {
  /** @type {Rule[]} */
  const rules = [];
  for (const line of text.split('\n')) {
    const entry = line.trim();
    if (entry === '' || entry.startsWith('#')) continue;
    if (/^\S/.test(line)) rules.push({ path: entry, remove: [], set: [] });
    else if (entry.startsWith('!')) rules.at(-1)?.remove.push(entry.slice(1).trim().toLowerCase());
    else {
      const at = entry.indexOf(':');
      rules.at(-1)?.set.push([entry.slice(0, at).toLowerCase(), entry.slice(at + 1).trim()]);
    }
  }
  return rules;
}

/**
 * Gives the headers of a path as Cloudflare does: rules that match are joined, and "!" takes away what an
 * earlier rule set.
 *
 * @param {Rule[]} rules The rules.
 * @param {string} path The path of the request.
 * @returns {Record<string, string>} The headers.
 */
export function headersFor(rules, path) {
  /** @type {Record<string, string>} */
  const headers = {};
  for (const rule of rules) {
    const matches = rule.path.endsWith('*')
      ? path.startsWith(rule.path.slice(0, -1))
      : path === rule.path;
    if (!matches) continue;
    for (const name of rule.remove) delete headers[name];
    for (const [name, value] of rule.set)
      headers[name] = headers[name] === undefined ? value : `${headers[name]}, ${value}`;
  }
  return headers;
}

/**
 * Finds the file of a path.
 *
 * @param {string} folder The build.
 * @param {string} path The path of the request.
 * @returns {string} The file, or the shell when the path has none.
 */
function fileOf(folder, path) {
  const shell = join(folder, 'index.html');
  try {
    const file = resolve(folder, `.${decodeURIComponent(path)}`);
    const inside = file.startsWith(resolve(folder) + sep) && path !== '/_headers';
    return inside && existsSync(file) && statSync(file).isFile() ? file : shell;
  } catch {
    return shell;
  }
}

/**
 * Serves a build.
 *
 * @param {string} folder The build.
 * @param {number} port The port; 0 takes a free one.
 * @returns {Promise<import('node:http').Server>} The server, once it answers.
 */
export async function preview(folder, port) {
  const rules = readHeaders(readFileSync(join(folder, '_headers'), 'utf8'));
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').replace(/[?#].*$/s, '');
    if (path.startsWith('/api/')) {
      response.writeHead(404).end();
      return;
    }
    const file = fileOf(folder, path);
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    response.writeHead(200, { 'content-type': type, ...headersFor(rules, path) });
    response.end(readFileSync(file));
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
