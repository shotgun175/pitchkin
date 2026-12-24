// Checks a finished build of the app: its content policy, the two scripts that run before the app, the
// tags that a link preview reads, its headers, and that a production build holds nothing meant for tests.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ANNOUNCER_HASH, ANNOUNCER_STYLE, cspDirectives, HEADERS } from '../apps/web/config/csp.ts';
import { flavorFrom } from '../apps/web/config/flavor.ts';
import { isMain, report } from './lib/cli.mjs';

/** @typedef {import('../apps/web/config/flavor.ts').FlavorName} FlavorName */

/** @type {FlavorName[]} */
const FLAVORS = ['production', 'staging', 'e2e'];
const POLICY = /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy\b[^>]*>/gi;
/** The sources that a policy writes in quotes. */
const QUOTED = /^(?:none|self|script|unsafe-hashes|sha256-.+)$/;
const SCRIPT_HASH = /^'sha256-[A-Za-z0-9+/]{43}='$/;
const FIRST_SCRIPTS = ['tt.js', 'floor.js'];
/** Each stands in the page once; a preview of any link says no more than this. */
const TAGS = [
  '<title>Pitchkin</title>',
  '<meta property="og:title" content="Pitchkin" />',
  '<meta property="og:description" content="Share costs with friends." />',
];
/** What tells the emulator, its project, the test language and the diagnostics screen. */
const TEST_ONLY = [':9099', 'demo-pitchkin', 'en-XA', 'pk-diagnostics'];

/**
 * Compares a policy with the one of its build. The order of directives and sources says nothing.
 *
 * @param {string} content The policy.
 * @param {FlavorName} name The build.
 * @returns {string[]} Problems.
 */
function policyProblems(content, name) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, string[]>} */
  const found = new Map();
  for (const part of content.split(';')) {
    const [directive = '', ...sources] = part.trim().split(/\s+/);
    if (directive === '') continue;
    if (found.has(directive)) problems.push(`the policy has ${directive} twice`);
    else found.set(directive, sources);
  }
  const expected = cspDirectives({ ...flavorFrom({}), name });
  for (const [directive, plain] of Object.entries(expected)) {
    const sources = found.get(directive);
    found.delete(directive);
    if (sources === undefined) {
      problems.push(`the policy lacks ${directive}`);
      continue;
    }
    const wanted = plain.map((source) => (QUOTED.test(source) ? `'${source}'` : source));
    const isScript = directive === 'script-src';
    for (const source of wanted)
      if (!sources.includes(source)) problems.push(`${directive} lacks ${source}`);
    for (const source of sources)
      if (!wanted.includes(source) && !(isScript && SCRIPT_HASH.test(source)))
        problems.push(`${directive} has ${source}, which it must not`);
    if (isScript && !sources.some((source) => SCRIPT_HASH.test(source)))
      problems.push('script-src has no hash of a script');
  }
  for (const directive of found.keys())
    problems.push(`the policy has ${directive}, which it must not`);
  if (name === 'production')
    for (const host of ['localhost', '127.0.0.1'])
      if (content.includes(host)) problems.push(`the policy names ${host}`);
  return problems;
}

/**
 * Checks the page that every address of the app gets.
 *
 * @param {string} html The page.
 * @param {FlavorName} name The build.
 * @returns {string[]} Problems.
 */
function pageProblems(html, name) {
  /** @type {string[]} */
  const problems = [];
  const policies = [...html.matchAll(POLICY)];
  if (policies.length !== 1)
    problems.push(`${policies.length} policies in a meta tag; there must be exactly one`);
  const [policy] = policies;
  if (policy !== undefined)
    problems.push(...policyProblems(/\bcontent="([^"]*)"/i.exec(policy[0])?.[1] ?? '', name));

  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)];
  FIRST_SCRIPTS.forEach((file, index) => {
    const tag = `<script src="/${file}">`;
    if (scripts[index]?.[0] !== tag)
      problems.push(`the ${index === 0 ? 'first' : 'second'} script must be ${tag}`);
    const at = html.indexOf(tag);
    if (policy !== undefined && at !== -1 && at < policy.index)
      problems.push(`/${file} comes before the policy`);
  });

  if (/<[^>]*\sstyle\s*=/i.test(html)) problems.push('has a style attribute');
  if (/\bdata:/i.test(html)) problems.push('has a data: address');
  for (const tag of TAGS) if (html.split(tag).length !== 2) problems.push(`must hold ${tag} once`);
  const previews = html.match(/<meta\b[^>]*\bog:/gi)?.length ?? 0;
  if (previews !== 2) problems.push(`has ${previews} og: tags; there must be 2`);
  return problems;
}

/**
 * Checks a build.
 *
 * @param {string} folder Its folder.
 * @param {FlavorName} name Which build it must be.
 * @returns {string[]} Problems, each with the file it is in.
 */
export function buildProblems(folder, name) {
  if (!existsSync(join(folder, 'index.html')))
    return ['there is no build here; run npm run build first'];
  const problems = pageProblems(readFileSync(join(folder, 'index.html'), 'utf8'), name).map(
    (problem) => `index.html: ${problem}`,
  );
  const headers = join(folder, '_headers');
  if (!existsSync(headers) || readFileSync(headers, 'utf8') !== HEADERS)
    problems.push('_headers: differs from HEADERS in apps/web/config/csp.ts');
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = file.slice(join(folder, '/').length).replaceAll('\\', '/');
    const text = readFileSync(file, 'utf8');
    if (path.endsWith('.css') && /\bdata:/i.test(text))
      problems.push(`${path}: has a data: address`);
    if (name === 'production')
      for (const mark of TEST_ONLY)
        if (text.includes(mark)) problems.push(`${path}: holds ${mark}`);
  }
  return problems;
}

/**
 * Reads the part of the installed SvelteKit that writes the announcer.
 *
 * @returns {string} Its source.
 */
export function announcerSource() {
  const kit = dirname(createRequire(import.meta.url).resolve('@sveltejs/kit/package.json'));
  return readFileSync(join(kit, 'src', 'runtime', 'components', 'root.svelte'), 'utf8');
}

/**
 * Checks that the one style the policy allows is still the one SvelteKit writes.
 *
 * @param {string} source What announcerSource gives.
 * @param {{ hash?: string }} [pinned] Another hash, for a test.
 * @returns {string[]} Problems.
 */
export function announcerProblems(source, { hash = ANNOUNCER_HASH } = {}) {
  const tag = /<div\b[^>]*\bid="svelte-announcer"[^>]*>/.exec(source)?.[0] ?? '';
  /** @type {string[]} */
  const problems = [];
  if (/\bstyle="([^"]*)"/.exec(tag)?.[1] !== ANNOUNCER_STYLE)
    problems.push(
      "SvelteKit's route announcer has another style now; its new hash belongs in apps/web/config/csp.ts, once somebody has looked at it",
    );
  if (`sha256-${createHash('sha256').update(ANNOUNCER_STYLE).digest('base64')}` !== hash)
    problems.push('ANNOUNCER_HASH in apps/web/config/csp.ts is not the hash of ANNOUNCER_STYLE');
  return problems;
}

/**
 * Runs every check.
 *
 * @param {string} folder The folder of the build.
 * @param {FlavorName} name Which build it must be.
 * @returns {string[]} Problems.
 */
export function checkBuild(folder, name) {
  return [...buildProblems(folder, name), ...announcerProblems(announcerSource())];
}

/**
 * Reads the command line.
 *
 * @returns {{ folder: string, name: FlavorName } | null} What to check, or null when it says something else.
 */
function readArgs() {
  try {
    const { values, positionals } = parseArgs({
      options: { env: { type: 'string' } },
      allowPositionals: true,
    });
    const name = FLAVORS.find((flavor) => flavor === values.env);
    const [folder, ...others] = positionals;
    if (name === undefined || folder === undefined || others.length > 0) return null;
    return { folder: resolve(folder), name };
  } catch {
    return null;
  }
}

if (isMain(import.meta.url)) {
  const args = readArgs();
  if (args === null) {
    console.error('usage: node scripts/check-build.mjs <folder> --env production|staging|e2e');
    process.exitCode = 1;
  } else report('check-build', checkBuild(args.folder, args.name));
}
