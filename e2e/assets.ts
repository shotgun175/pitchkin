// What Cloudflare answers for the files of a built app. The scripts read this file as well, so it imports
// nothing but Node's own modules.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';

const TYPES: Readonly<Record<string, string>> = {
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

/** One path of a _headers file. */
export type Rule = { path: string; remove: string[]; set: [string, string][] };

/**
 * Reads a _headers file.
 *
 * @param text Its text.
 * @returns The rules, in order.
 */
export function readHeaders(text: string): Rule[] {
  const rules: Rule[] = [];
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
 * @param rules The rules.
 * @param path The path of the request.
 * @returns The headers.
 */
export function headersFor(rules: readonly Rule[], path: string): Record<string, string> {
  const headers = new Map<string, string>();
  for (const rule of rules) {
    const matches = rule.path.endsWith('*')
      ? path.startsWith(rule.path.slice(0, -1))
      : path === rule.path;
    if (!matches) continue;
    for (const name of rule.remove) headers.delete(name);
    for (const [name, value] of rule.set) {
      const before = headers.get(name);
      headers.set(name, before === undefined ? value : `${before}, ${value}`);
    }
  }
  return Object.fromEntries(headers);
}

/**
 * Finds the file of a path.
 *
 * @param folder The build.
 * @param path The path of the request.
 * @returns The file, or the shell when the path has none.
 */
function fileOf(folder: string, path: string): string {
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
 * Answers for a path with a file of a build.
 *
 * @param folder The build.
 * @param path The path of the request, without a query.
 * @returns The headers and the content.
 */
export function assetOf(
  folder: string,
  path: string,
): { headers: Record<string, string>; body: Buffer } {
  const file = fileOf(folder, path);
  const rules = readHeaders(readFileSync(join(folder, '_headers'), 'utf8'));
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  return {
    headers: { 'content-type': type, ...headersFor(rules, path) },
    body: readFileSync(file),
  };
}

/** What the app is made of. Whatever is newer than the built app is not in it. */
const SOURCES = [
  ...['apps/web/src', 'apps/web/static', 'apps/web/config', 'apps/web/vite.config.ts'],
  'packages/engine/src',
];

/** Finds the last change in a folder. One that lost a file changed too, which only the folder itself says. */
function lastChange(path: string): number {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(stat.mtimeMs, ...readdirSync(path).map((name) => lastChange(join(path, name))));
}

/** The folder of a build for the end-to-end tests: build-e2e, or one of those beside it. */
const FOR_TESTS = /^build-e2e(?:-[a-z]+)?$/;

/**
 * Says whether the app still has to be built, for the first time or again.
 *
 * @param root The repository root.
 * @param folder The folder of the built app.
 * @returns What to do, or null when it can be served.
 */
export function lacksApp(root: string, folder: string): string | null {
  const web = join(root, 'apps', 'web');
  const isOurs = dirname(folder) === web;
  const command =
    isOurs && FOR_TESTS.test(basename(folder))
      ? 'Run: npm run build:e2e'
      : isOurs && basename(folder) === 'build'
        ? 'Run: npm run build'
        : `Build it into ${folder}`;
  const index = join(folder, 'index.html');
  if (!existsSync(index)) return `The app is not built. ${command}`;
  const built = lastChange(index);
  return SOURCES.some((source) => lastChange(join(root, source)) > built)
    ? `The built app is older than its code. ${command}`
    : null;
}
