// Checks a finished build of the app against its sources. The page is app.html with the block that SvelteKit
// writes in its one known form, every file is on a list, and the code says which build it is. Whatever is
// not known fails, so an update of SvelteKit that writes another block fails here until somebody reads it.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import ts from 'typescript';
import { ANNOUNCER_HASH, ANNOUNCER_STYLE, cspDirectives, HEADERS } from '../apps/web/config/csp.ts';
import { flavorFrom, flavorOf } from '../apps/web/config/flavor.ts';
import {
  buildCatalogs,
  floorTextsOf,
  readMessages,
} from '../apps/web/src/lib/i18n/catalog-plugin.ts';
import { isPageOf, precacheList } from '../apps/web/src/lib/sw/cache.ts';
import { isMain, report } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';
import { licensesProblems } from './licenses-txt.mjs';

/** @typedef {import('../apps/web/config/flavor.ts').Flavor} Flavor */
/** @typedef {import('../apps/web/config/flavor.ts').FlavorName} FlavorName */
/** @typedef {{ path: string, texts: string[] }} Code */

/** @type {FlavorName[]} */
const FLAVORS = ['production', 'staging', 'e2e'];
/** The sources that a policy writes in quotes. */
const QUOTED = /^(?:none|self|script|unsafe-hashes|sha256-.+)$/;

/** Files that the build makes: hashed ones, the version that SvelteKit polls, the service worker and the licenses. */
const MADE = [
  /^index\.html$/,
  /^_app\/version\.json$/,
  /^_app\/immutable\/(?:chunks|entry|nodes)\/(?:[\w.-]+\.)?[\w-]{8}\.js$/,
  /^_app\/immutable\/assets\/[\w.-]+\.[\w-]{8}\.(?:css|woff2)$/,
  /^service-worker\.js$/,
  /^licenses\.txt$/,
];
/** Files that come from apps/web/static as they are. */
const COPIED = [
  /^(?:_headers|robots\.txt|tt\.js|floor\.js|base\.css|manifest\.webmanifest)$/,
  /^\.well-known\/security\.txt$/,
  /^icons\/[a-z0-9-]+\.(?:png|svg)$/,
  /^fonts\/(?:OFL\.txt|[\w-]+\.woff2)$/,
];

/**
 * How app.html begins, up to the policy. A second copy on purpose: a tag that belongs in the body would end
 * the head there, and browsers follow a policy in the head only.
 */
const APP_START = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>Pitchkin</title>
    <meta name="robots" content="noindex, nofollow" />
    <meta property="og:title" content="Pitchkin" />
    <meta property="og:description" content="Share costs with friends." />
    <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
    `;
/** What follows the policy: the two scripts, links and named meta tags, and nothing around the app. */
const APP_REST = [
  /\n {4}<script src="\/tt\.js"><\/script>/y,
  /\n {4}<script src="\/floor\.js"><\/script>/y,
  /(?:\n {4}<(?:link|meta name="[\w-]+")(?: [\w-]+="[^"<>]*")* \/>)*/y,
  /\n {2}<\/head>/y,
  /\n {2}<body>/y,
  /\n {4}<div class="pk-root">%sveltekit\.body%<\/div>/y,
  /\n {2}<\/body>\n<\/html>\n$/y,
];

/** What tells the emulator and a server on the developer's computer. */
const LOCAL = [
  /localhost:\d+/,
  /(?<![\d.])127\.\d[\d.]*(?::\d+)?/,
  /(?<![\d.])0\.0\.0\.0/,
  /\[::1\]/,
  /demo-pitchkin/,
];
/** What tells the made-up test languages and the diagnostics screen, by the name to look for. */
const TEST_ONLY = {
  'en-XA': /(?<![a-z])[a-z]{2,3}-x[ab](?![a-z])/,
  'pk-diagnostics': /pk-diagnostics/,
};
/** An address that is a file of its own, or a script. */
const INLINE_ADDRESS = /^\s*(?:data:[\w+.-]*(?:\/[\w+.-]+)?[;,]|javascript:)/;
/**
 * The marks of TEST_ONLY that staging and e2e builds must hold, and where, because the ban for production
 * proves nothing once a mark has another name. The check asks for a line here as soon as a build holds a mark
 * in a new place; _app stands for all the hashed scripts.
 */
export const PROVEN = [
  'floor.js: en-XA',
  '_app: en-XA',
  '_app: pk-diagnostics',
  'service-worker.js: en-XA',
];

/** What tells that a library of the page got into the service worker. */
const NOT_IN_WORKER = { Dexie: /dexie/i, Svelte: /svelte\.dev\/e\/(?!kit\/)/ };

/** What an SVG file may hold: shapes and colors. */
const SVG_TAGS = new Set(
  'svg g defs symbol use title desc path rect circle ellipse line polyline polygon clipPath mask linearGradient radialGradient stop'.split(
    ' ',
  ),
);

/**
 * Gives the start of a text, for a message.
 *
 * @param {string} text The text.
 * @returns {string} Its first line, shortened, in quotes.
 */
function quote(text) {
  const [line = ''] = text.trimStart().split('\n');
  return JSON.stringify(line.length > 90 ? `${line.slice(0, 90)}...` : line.trimEnd());
}

/**
 * Compares a policy with the one of its build. The order of directives and sources says nothing.
 *
 * @param {string} content The policy.
 * @param {FlavorName} name The build.
 * @param {string} script The one inline script of the page.
 * @returns {string[]} Problems.
 */
function policyProblems(content, name, script) {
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
  const hash = `sha256-${createHash('sha256').update(script).digest('base64')}`;
  expected['script-src'] = [...(expected['script-src'] ?? []), hash];
  for (const [directive, plain] of Object.entries(expected)) {
    const sources = found.get(directive);
    found.delete(directive);
    if (sources === undefined) {
      problems.push(`the policy lacks ${directive}`);
      continue;
    }
    const wanted = plain.map((source) => (QUOTED.test(source) ? `'${source}'` : source));
    for (const source of wanted)
      if (!sources.includes(source))
        problems.push(
          source === `'${hash}'`
            ? 'script-src lacks the hash of the script that starts the app'
            : `${directive} lacks ${source}`,
        );
    for (const source of sources)
      if (!wanted.includes(source)) problems.push(`${directive} has ${source}, which it must not`);
  }
  for (const directive of found.keys())
    problems.push(`the policy has ${directive}, which it must not`);
  return problems;
}

const HASHED = String.raw`/_app/immutable/(?:assets|chunks|entry|nodes)/[\w.-]+`;
/** What SvelteKit writes into the head: the policy, then the files that the first screen needs. */
const KIT_HEAD = new RegExp(
  String.raw`<meta http-equiv="content-security-policy" content="([^"<>]*)">` +
    String.raw`((?:\n\t\t<link href="${HASHED}\.js" rel="modulepreload">)*)\n\t\t` +
    String.raw`((?:\n\t\t<link href="${HASHED}\.css" rel="stylesheet">)*)`,
  'y',
);

/**
 * Writes the script that SvelteKit puts into the body, which starts the app and registers the worker.
 *
 * @param {{ id: string, version: string, start: string, app: string, worker: boolean }} parts What differs
 *   from one build to the next.
 * @returns {string} The script.
 */
export function startScript({ id, version, start, app, worker }) {
  const register = `

					if ('serviceWorker' in navigator) {
						const script_url = '/service-worker.js';
						const policy = globalThis?.window?.trustedTypes?.createPolicy(
							'sveltekit-trusted-url',
							{ createScriptURL(url) { return url; } }
						);
						const sanitised = policy?.createScriptURL(script_url) ?? script_url;
						addEventListener('load', function () {
							navigator.serviceWorker.register(sanitised, { type: 'module' });
						});
					}`;
  return `
				{
					__sveltekit_${id} = {
						base: "",
						version: "${version}"
					};

					const element = document.currentScript.parentElement;

					import("${start}").then(async (kit) => {
						kit.init(__sveltekit_${id});
						const app = await import("${app}");
						kit.start(app, element);
					});${worker ? register : ''}
				}
			`;
}

/**
 * Checks app.html itself, because the page is held to it.
 *
 * @param {string} source app.html.
 * @returns {string[]} The first problem, if there is one.
 */
function sourceProblems(source) {
  const mark = '%sveltekit.head%';
  if (!source.startsWith(`${APP_START}${mark}`))
    return [
      'must begin as APP_START in scripts/check-build.mjs does, or the policy may end up where browsers ignore it',
    ];
  let at = APP_START.length + mark.length;
  for (const part of APP_REST) {
    part.lastIndex = at;
    if (!part.test(source))
      return [
        `has ${quote(source.slice(at))} where APP_REST in scripts/check-build.mjs wants another tag`,
      ];
    at = part.lastIndex;
  }
  return [];
}

/**
 * Reads the page that every address of the app gets.
 *
 * @param {string} html The page.
 * @param {string} source app.html.
 * @param {FlavorName} name The build.
 * @returns {{ problems: string[], files: string[], version: string, worker: boolean }} Problems, the files that
 *   SvelteKit's block names, the version it gives, and whether it registers a worker. A page that differs
 *   gets one problem, at the first difference.
 */
function readPage(html, source, name) {
  const [before = '', middle = '', after = ''] = source.split(/%sveltekit\.(?:head|body)%/);
  let at = 0;
  /** @param {string} problem */
  const stop = (problem) => ({
    problems: [`line ${html.slice(0, at).split('\n').length}: ${problem}`],
    files: [],
    version: '',
    worker: false,
  });
  /**
   * Steps over a text that must come next.
   *
   * @param {string} text The text.
   * @param {string} what Where it comes from.
   * @returns {ReturnType<typeof stop> | null} What is wrong.
   */
  const take = (text, what) => {
    for (const line of text.split(/(?<=\n)/)) {
      if (!html.startsWith(line, at))
        return stop(`has ${quote(html.slice(at))} where ${what} has ${quote(line)}`);
      at += line.length;
    }
    return null;
  };

  const wrongStart = take(before, 'app.html');
  if (wrongStart) return wrongStart;
  KIT_HEAD.lastIndex = at;
  const head = KIT_HEAD.exec(html);
  if (head === null)
    return stop(`has ${quote(html.slice(at))} where SvelteKit writes the policy and its files`);
  const [all, content = '', scripts = '', styles = ''] = head;
  at += all.length;
  const wrongMiddle = take(middle, 'app.html');
  if (wrongMiddle) return wrongMiddle;
  const wrongTag = take('\n\t\t\t<script>', 'SvelteKit');
  if (wrongTag) return wrongTag;
  const script = html.slice(at, html.indexOf('</script>', at));
  const start = /import\("([^"]*)"\)\.then/.exec(script)?.[1] ?? '';
  const app = /await import\("([^"]*)"\)/.exec(script)?.[1] ?? '';
  const parts = {
    id: /__sveltekit_(\w+) = /.exec(script)?.[1] ?? '',
    version: /version: "([\w.-]*)"/.exec(script)?.[1] ?? '',
    start: new RegExp(`^${HASHED}\\.js$`).test(start) ? start : '(a hashed file)',
    app: new RegExp(`^${HASHED}\\.js$`).test(app) ? app : '(a hashed file)',
    worker: script.includes('serviceWorker'),
  };
  const wrongScript = take(`${startScript(parts)}</script>\n\t\t`, 'SvelteKit');
  if (wrongScript) return wrongScript;
  const wrongEnd = take(after, 'app.html');
  if (wrongEnd) return wrongEnd;
  if (at !== html.length) return stop(`has ${quote(html.slice(at))} after its end`);
  const links = [...`${scripts}${styles}`.matchAll(/href="([^"]*)"/g)].map(([, href = '']) => href);
  return {
    problems: policyProblems(content, name, script),
    files: [...links, start, app],
    version: parts.version,
    worker: parts.worker,
  };
}

/**
 * Reads every text that a script holds, with its escapes read and its pieces joined, so that 'a' + 'b' is
 * found as ab. Comments and regular expressions are left out: a phone sends neither anywhere.
 *
 * @param {string} source The script.
 * @returns {string[]} The texts. A NUL stands for each part that is only known when the script runs.
 */
function textsOf(source) {
  /** @type {string[]} */
  const texts = [];
  /** @type {(node: ts.Node) => string} */
  const read = (node) => {
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return read(node.expression);
    if (ts.isTemplateExpression(node))
      return node.templateSpans.reduce(
        (text, span) => text + read(span.expression) + span.literal.text,
        node.head.text,
      );
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return read(node.left) + read(node.right);
    visit(node);
    return '\0';
  };
  /** @type {(node: ts.Node) => void} */
  const visit = (node) =>
    ts.forEachChild(node, (child) => {
      const text = read(child);
      if (text !== '\0') texts.push(text);
    });
  visit(ts.createSourceFile('x.js', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS));
  return texts;
}

/**
 * Reads the settings that a build of each name has, from wrangler.jsonc.
 *
 * @param {string} root The repository root.
 * @returns {Record<string, import('../apps/web/config/flavor.ts').WorkerVars>} The settings by name.
 */
function settings(root) {
  const text = readFileSync(join(root, 'wrangler.jsonc'), 'utf8');
  const { config } = ts.parseConfigFileTextToJson('wrangler.jsonc', text);
  return { production: config.vars, staging: config.env.staging.vars, e2e: config.env.e2e.vars };
}

/**
 * Checks what the code says about the build it is part of; the root layout holds it as JSON.
 *
 * @param {Code[]} codes The hashed scripts.
 * @param {FlavorName} name The build it must be.
 * @param {string} root The repository root.
 * @returns {{ problems: string[], flavor: Flavor | null }} Problems, and what the code says.
 */
function readBuiltFlavor(codes, name, root) {
  const found = new Set(
    codes.flatMap(({ texts }) => texts.filter((text) => text.startsWith('{"name":"'))),
  );
  const [text] = found;
  if (text === undefined || found.size > 1)
    return {
      problems: [`_app: the code says ${found.size} times which build it is; it must say so once`],
      flavor: null,
    };
  const flavor = /** @type {Flavor} */ (JSON.parse(text));
  if (flavor.name !== name)
    return { problems: [`_app: this is a build for ${flavor.name}, not for ${name}`], flavor };
  const vars = settings(root)[name];
  if (vars === undefined) throw new Error(`wrangler.jsonc has no settings for ${name}`);
  const { version, build } = flavor.config;
  const { buildId, killSwitch } = flavor;
  const expected = flavorOf(name, vars, { version, build, buildId, killSwitch });
  /** @type {string[]} */
  const problems = [];
  for (const key of /** @type {const} */ (['env', 'origin', 'firebase']))
    if (!isDeepStrictEqual(flavor.config[key], expected.config[key]))
      problems.push(`_app: the code has another ${key} than a build for ${name}`);
  for (const key of /** @type {const} */ (['outDir', 'pseudo', 'diagnostics']))
    if (flavor[key] !== expected[key])
      problems.push(`_app: the code has another ${key} than a build for ${name}`);
  return { problems, flavor };
}

/**
 * Looks for what a build must not hold, and for what a test build must.
 *
 * @param {Code[]} codes Every script of the build.
 * @param {FlavorName} name The build.
 * @param {string} root The repository root.
 * @param {readonly string[]} proven The marks that a test build must hold, as in PROVEN.
 * @returns {string[]} Problems.
 */
function codeProblems(codes, name, root, proven) {
  const all = settings(root);
  const own = all[name]?.APP_ORIGIN;
  const others = Object.values(all)
    .map((vars) => vars.APP_ORIGIN)
    .filter((origin) => origin !== own && !origin.includes('localhost'))
    .map((origin) => new URL(origin).host);
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const { path, texts } of codes)
    for (const raw of texts) {
      const text = raw
        .toLowerCase()
        .replace(/%([0-7][0-9a-f])/g, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
      const [address] = INLINE_ADDRESS.exec(text) ?? [];
      if (address !== undefined) problems.push(`${path}: has a ${address.trim()} address`);
      for (const host of others) if (text.includes(host)) problems.push(`${path}: holds ${host}`);
      if (name !== 'e2e')
        for (const mark of LOCAL) {
          const [match] = mark.exec(text) ?? [];
          if (match !== undefined) problems.push(`${path}: holds ${match}`);
        }
      for (const [mark, pattern] of Object.entries(TEST_ONLY)) {
        const [match] = pattern.exec(text) ?? [];
        if (match === undefined) continue;
        if (name === 'production') problems.push(`${path}: holds ${match}`);
        else seen.add(`${path.startsWith('_app/') ? '_app' : path}: ${mark}`);
      }
    }
  if (name !== 'production') {
    for (const mark of proven)
      if (!seen.has(mark))
        problems.push(`${mark} is not there, so its ban in production proves nothing`);
    for (const mark of seen)
      if (!proven.includes(mark))
        problems.push(`${mark} is there now; add it to PROVEN in scripts/check-build.mjs`);
  }
  return [...new Set(problems)];
}

/**
 * Checks that a style sheet loads files of this site only.
 *
 * @param {string} source The style sheet.
 * @returns {string[]} Problems.
 */
function styleProblems(source) {
  const text = source
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/\\(.)/g, '$1');
  /** @type {string[]} */
  const problems = [];
  if (/@import/i.test(text)) problems.push('has an @import');
  if (/\bdata:/i.test(text)) problems.push('has a data: address');
  for (const [, address = ''] of text.matchAll(/url\(\s*["']?([^"')]*)/gi))
    if (/^(?:\/\/|\\|[a-z][a-z\d+.-]*:)/i.test(address))
      problems.push(`loads ${address} from elsewhere`);
  return problems;
}

/**
 * Checks that an SVG file holds shapes and nothing that runs or loads.
 *
 * @param {string} source The file.
 * @returns {string[]} Problems.
 */
function svgProblems(source) {
  const piece = /<\/?([\w:-]+)((?:\s+[\w:-]+="[^"<&]*")*)\s*\/?>|<!--(?:(?!--)[^])*-->|[^<&]+/y;
  /** @type {string[]} */
  const problems = [];
  let at = 0;
  while (at < source.length) {
    piece.lastIndex = at;
    const match = piece.exec(source);
    if (match === null)
      return [...problems, `has ${quote(source.slice(at))}, which is not plain SVG`];
    at = piece.lastIndex;
    const [whole, tag, attributes = ''] = match;
    if (whole.startsWith('</')) continue;
    if (tag !== undefined && !SVG_TAGS.has(tag)) problems.push(`has <${tag}>`);
    for (const [, name = '', value = ''] of attributes.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      const isLink = /^(?:.*:)?(?:href|src|base)$/i.test(name);
      if (/^(?:on|style$)/i.test(name)) problems.push(`has the attribute ${name}`);
      else if ((isLink && !value.startsWith('#')) || /url\(\s*(?!#)/i.test(value))
        problems.push(`has ${name}="${value}", which leads outside`);
    }
  }
  return problems;
}

/**
 * Takes the texts out of floor.js, which are the one part that the build writes.
 *
 * @param {string} source The script.
 * @returns {{ rest: string, texts: unknown } | null} The rest and the texts, or null when these are not plain data.
 */
function readFloor(source) {
  const parts =
    /^([^]*\/\* texts \*\/\s*(?:\/\*[^*]*\*\/\s*)?var texts = )(.*)(;\n\s*\/\* end of texts \*\/[^]*)$/.exec(
      source,
    );
  if (parts === null) return null;
  try {
    return { rest: `${parts[1]}${parts[3]}`, texts: JSON.parse(parts[2] ?? '') };
  } catch {
    return null;
  }
}

/**
 * Reads the texts of the app.
 *
 * @param {string} root The repository root.
 * @param {boolean} [withPseudo] Whether to add the made-up language.
 * @returns {ReturnType<typeof buildCatalogs>['catalogs']} The texts by language.
 */
function catalogsOf(root, withPseudo = false) {
  const folder = join(root, 'apps', 'web', 'src', 'lib', 'i18n', 'messages');
  return buildCatalogs(readMessages(folder), withPseudo).catalogs;
}

/**
 * Gives the texts that floor.js must have.
 *
 * @param {string} root The repository root.
 * @param {FlavorName} name The build.
 * @returns {ReturnType<typeof floorTextsOf>} The texts by language.
 */
function catalogTexts(root, name) {
  return floorTextsOf(catalogsOf(root, name !== 'production'));
}

/**
 * Finds the hashed scripts that the page never loads: no file that it does load names them.
 *
 * @param {string} folder The build.
 * @param {string[]} files Its files.
 * @returns {string[]} Problems.
 */
function strayProblems(folder, files) {
  const waiting = new Set(files.filter((path) => /^_app\/immutable\/.*\.js$/.test(path)));
  const open = ['index.html'];
  for (let path = open.pop(); path !== undefined; path = open.pop()) {
    const text = readFileSync(join(folder, path), 'utf8');
    for (const other of waiting)
      if (text.includes(other.slice(other.lastIndexOf('/') + 1))) {
        waiting.delete(other);
        open.push(other);
      }
  }
  return [...waiting].map((path) => `${path}: nothing that the page loads names it`);
}

/**
 * Finds the texts that a script names and that are not there when it runs: a phone would show nothing in
 * their place. What the page starts with is there for every script that loads later; a file that loads by
 * itself has only what it imports beside that. The first page may have no text that it does not name, or
 * every phone would wait for it.
 *
 * @param {string} folder The build.
 * @param {string[]} files Its files.
 * @param {string[]} first The scripts that the page starts with.
 * @param {Set<string>} keys The keys of the texts.
 * @returns {string[]} Problems.
 */
function textProblems(folder, files, first, keys) {
  const byName = new Map(
    files
      .filter((path) => /^_app\/immutable\/.*\.js$/.test(path))
      .map((path) => [path.slice(path.lastIndexOf('/') + 1), path]),
  );
  /** @type {Map<string, { has: Set<string>, names: Set<string>, imports: Set<string> }>} */
  const scripts = new Map();
  /** @type {Set<string>} */
  const later = new Set();
  /** The routes by the number of their script, as SvelteKit lists them in entry/app. @type {Map<string, string>} */
  const routes = new Map();
  for (const path of byName.values()) {
    const script = { has: new Set(), names: new Set(), imports: new Set() };
    scripts.set(path, script);
    /** @type {(node: ts.Node | undefined) => string | undefined} */
    const fileOf = (node) =>
      node !== undefined && ts.isStringLiteralLike(node)
        ? byName.get(node.text.slice(node.text.lastIndexOf('/') + 1))
        : undefined;
    /** @type {(node: ts.Node) => void} */
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const file = fileOf(node.moduleSpecifier);
        if (file !== undefined) script.imports.add(file);
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        const file = fileOf(node.arguments[0]);
        if (file !== undefined) later.add(file);
      } else if (ts.isStringLiteralLike(node) && keys.has(node.text)) {
        // A catalog has the key as the name of a property whose value is a message, which is a text or a list;
        // everything else asks for its text.
        const isOwn =
          ts.isPropertyAssignment(node.parent) &&
          node.parent.name === node &&
          (ts.isStringLiteralLike(node.parent.initializer) ||
            ts.isArrayLiteralExpression(node.parent.initializer));
        (isOwn ? script.has : script.names).add(node.text);
      }
      if (
        path.startsWith('_app/immutable/entry/app.') &&
        ts.isPropertyAssignment(node) &&
        ts.isStringLiteralLike(node.name) &&
        node.name.text.startsWith('/') &&
        ts.isArrayLiteralExpression(node.initializer)
      ) {
        // A route with data from the server has its number turned round, as ~5 or -6.
        const [number] = /-?\d+/.exec(node.initializer.elements[0]?.getText() ?? '') ?? [];
        const isTilde = node.initializer.elements[0]?.getText().startsWith('~') === true;
        if (number !== undefined)
          routes.set(String(isTilde || !number.startsWith('-') ? number : ~number), node.name.text);
      }
      ts.forEachChild(node, visit);
    };
    const source = readFileSync(join(folder, path), 'utf8');
    visit(ts.createSourceFile('x.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  }
  /** @type {(path: string, found: Set<string>) => Set<string>} */
  const withImports = (path, found) => {
    if (found.has(path)) return found;
    found.add(path);
    for (const other of scripts.get(path)?.imports ?? []) withImports(other, found);
    return found;
  };
  /** @type {Set<string>} */
  const start = new Set();
  for (const path of first) withImports(path, start);
  /** @type {(loaded: Set<string>) => string[]} */
  const lacking = (loaded) => {
    const all = [...loaded].flatMap((path) => scripts.get(path) ?? []);
    const there = new Set(all.flatMap(({ has }) => [...has]));
    return [...new Set(all.flatMap(({ names }) => [...names]))].filter((key) => !there.has(key));
  };
  /** @type {(path: string) => string | undefined} */
  const routeOf = (path) => routes.get(/\/nodes\/(\d+)\./.exec(path)?.[1] ?? '');
  const isFirst = (/** @type {string} */ path) =>
    routeOf(path) === '/' || /\/nodes\/[01]\./.test(path);
  const parts = [...later].sort();
  // The error screen shows when a part does not load, so it cannot wait for one.
  const page = new Set(start);
  for (const path of parts.filter(isFirst)) withImports(path, page);
  const all = [...page].flatMap((path) => scripts.get(path) ?? []);
  const named = new Set(all.flatMap(({ names }) => [...names]));
  const spare = [...new Set(all.flatMap(({ has }) => [...has]))].filter((key) => !named.has(key));
  const never = lacking(page);
  if (all.some(({ has }) => has.size > 0) && ![...routes.values()].includes('/'))
    return [
      'index.html: nobody can tell which script is the route /, so its texts are not held; read what SvelteKit writes into entry/app',
    ];
  return [
    ...never.map(
      (key) =>
        `index.html: the first page names ${key}, but does not load its text; add the key to FIRST in catalog-plugin.ts`,
    ),
    ...(spare.length === 0
      ? []
      : [
          `index.html: the first page loads ${spare.length} text${spare.length === 1 ? '' : 's'} that it does not name (${spare.slice(0, 3).join(', ')}${spare.length > 3 ? ', ...' : ''}); FIRST in catalog-plugin.ts has only what it needs, and nothing there may import lib/i18n/rest`,
        ]),
    ...parts
      .filter((path) => !isFirst(path))
      .flatMap((path) => {
        const route = routeOf(path);
        const what = route === undefined ? path : `${path}, the route ${route},`;
        return lacking(withImports(path, new Set(start)))
          .filter((key) => !never.includes(key))
          .map(
            (key) =>
              `${what} names ${key}, but nothing that loads with it has the text; import lib/i18n/rest there`,
          );
      }),
  ];
}

/**
 * Checks the service worker, which phones keep when all else of the app is gone.
 *
 * @param {string} source The script.
 * @param {string[]} hashed The hashed files of the build.
 * @param {string} stamp The hashes of the other files that it keeps, from `workerStamp`.
 * @param {boolean} isKill Whether it must be the one that takes the app off the phone.
 * @param {number | undefined} most The most bytes that it may have after gzip.
 * @returns {string[]} Problems.
 */
function workerProblems(source, hashed, stamp, isKill, most) {
  /** @type {string[]} */
  const problems = [];
  const file = ts.createSourceFile('x.js', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  /** @type {(node: ts.Node) => boolean} */
  const loads = (node) =>
    ts.isImportDeclaration(node) ||
    (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) ||
    node.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node) && node.text === 'importScripts') ||
    ts.forEachChild(node, loads) === true;
  if (loads(file)) problems.push('loads another file');
  const size = gzipSync(source, { level: 9 }).length;
  // Without a budget nothing is small enough.
  if (most === undefined || size > most)
    problems.push(`has ${size} bytes after gzip; size-budgets.json allows ${most}`);
  for (const [name, mark] of Object.entries(NOT_IN_WORKER))
    if (mark.test(source)) problems.push(`holds ${name}`);
  const lacking = hashed.filter((path) => !source.includes(path));
  if (source.includes('.unregister(') !== isKill)
    problems.push(isKill ? 'does not take itself off the phone' : 'is the one of a kill switch');
  else if (!isKill && lacking.length > 0)
    problems.push(`does not keep ${lacking.join(', ')}, so the app would not start offline`);
  else if (!isKill && !source.includes(stamp))
    problems.push('has other hashes than the files; build again');
  return problems.map((problem) => `service-worker.js: ${problem}`);
}

/**
 * Lists the files of a folder.
 *
 * @param {string} folder The folder.
 * @returns {string[]} Their paths in it, with slashes.
 */
export function filesOf(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(join(folder, '/').length))
    .map((path) => path.replaceAll('\\', '/'))
    .sort();
}

/**
 * Hashes the files that the service worker keeps and that have no hash in their name, as `STAMP` holds them.
 * While a deployment spreads, the server may give such a file of the build before.
 *
 * @param {string} folder The build.
 * @returns {string} `path:sha256` for each file, with commas in between.
 */
export function workerStamp(folder) {
  const files = filesOf(folder).filter(
    (path) => path !== 'index.html' && !path.startsWith('_app/'),
  );
  return precacheList(
    [],
    files.map((path) => ({ path })),
  )
    .filter((path) => path !== '/')
    .map((path) => {
      const hash = createHash('sha256').update(readFileSync(join(folder, path)));
      return `${path}:${hash.digest('hex')}`;
    })
    .join(',');
}

/**
 * Checks the files of a build against the list and against their sources.
 *
 * @param {string} folder The build.
 * @param {string[]} files Its files.
 * @param {string} root The repository root.
 * @param {FlavorName} name Which build it must be.
 * @returns {string[]} Problems.
 */
function fileProblems(folder, files, root, name) {
  const source = join(root, 'apps', 'web', 'static');
  const sources = filesOf(source);
  /** @type {string[]} */
  const problems = [];
  for (const path of files) {
    if (MADE.some((pattern) => pattern.test(path))) continue;
    if (!COPIED.some((pattern) => pattern.test(path)))
      problems.push(`${path}: is not a file that a build may hold`);
    else if (!sources.includes(path)) problems.push(`${path}: is not in apps/web/static`);
  }
  for (const path of sources) {
    if (!files.includes(path)) {
      problems.push(`${path}: is missing`);
      continue;
    }
    const [built, own] = [join(folder, path), join(source, path)].map((file) => readFileSync(file));
    if (built === undefined || own === undefined) continue;
    if (path === 'floor.js') {
      const floor = readFloor(built.toString());
      if (floor === null || floor.rest !== readFloor(own.toString())?.rest)
        problems.push('floor.js: differs from apps/web/static/floor.js');
      else if (!isDeepStrictEqual(floor.texts, catalogTexts(root, name)))
        problems.push('floor.js: has other texts than the catalog; build again');
    } else if (!built.equals(own)) problems.push(`${path}: differs from apps/web/static/${path}`);
  }
  for (const path of files) {
    const text = /\.(?:css|svg|js)$/.test(path) ? readFileSync(join(folder, path), 'utf8') : '';
    const found = path.endsWith('.css')
      ? styleProblems(text)
      : path.endsWith('.svg')
        ? svgProblems(text)
        : [];
    if (/[#@]\s*sourceMappingURL/.test(text)) found.push('names a source map');
    problems.push(...found.map((problem) => `${path}: ${problem}`));
  }
  return problems;
}

/**
 * Checks a build.
 *
 * @param {string} folder Its folder.
 * @param {FlavorName} name Which build it must be.
 * @param {{ root?: string, proven?: readonly string[] }} [parts] The repository with the sources, and the
 *   marks that a test build must hold, for a test.
 * @returns {string[]} Problems, each with the file it is in.
 */
export function buildProblems(folder, name, { root = ownRoot(), proven = PROVEN } = {}) {
  const index = join(folder, 'index.html');
  if (!existsSync(index)) return ['there is no build here; run npm run build first'];
  const files = filesOf(folder);
  const template = readFileSync(join(root, 'apps', 'web', 'src', 'app.html'), 'utf8');
  const html = readFileSync(index, 'utf8');
  const page = readPage(html, template, name);
  const problems = [
    ...sourceProblems(template).map((problem) => `app.html: ${problem}`),
    ...page.problems.map((problem) => `index.html: ${problem}`),
  ];

  const named = [...template.matchAll(/\b(?:href|src)="([^"]*)"/g)].map(([, path = '']) => path);
  for (const path of new Set([...page.files, ...named]))
    if (!files.includes(path.slice(1)))
      problems.push(`index.html: names ${path}, which is not in the build`);
  problems.push(...fileProblems(folder, files, root, name));
  if (page.problems.length === 0) {
    problems.push(...strayProblems(folder, files));
    // SvelteKit loads the root layout before any route, though the page does not name it.
    const first = files.filter(
      (path) => page.files.includes(`/${path}`) || /^_app\/immutable\/nodes\/0\./.test(path),
    );
    problems.push(
      ...textProblems(folder, files, first, new Set(Object.keys(catalogsOf(root)['en'] ?? {}))),
    );
  }
  if (readFileSync(join(root, 'apps', 'web', 'static', '_headers'), 'utf8') !== HEADERS)
    problems.push('_headers: differs from HEADERS in apps/web/config/csp.ts');

  const codes = files
    .filter((path) => path.endsWith('.js'))
    .map((path) => ({ path, texts: textsOf(readFileSync(join(folder, path), 'utf8')) }));
  const hashed = codes.filter(({ path }) => path.startsWith('_app/'));
  const { problems: wrongFlavor, flavor } = readBuiltFlavor(hashed, name, root);
  // The worker of a kill switch takes itself off the phone and says nothing, so it has no texts.
  const wanted = flavor?.killSwitch
    ? proven.filter((mark) => !mark.startsWith('service-worker.js'))
    : proven;
  problems.push(...wrongFlavor, ...codeProblems(codes, name, root, wanted));
  if (flavor !== null && page.version !== '') {
    const version = join(folder, '_app', 'version.json');
    if (page.version !== flavor.buildId)
      problems.push(`index.html: starts ${page.version}, but the code is ${flavor.buildId}`);
    if (!existsSync(version) || readFileSync(version, 'utf8') !== `{"version":"${page.version}"}`)
      problems.push('_app/version.json: does not hold the version of the page');
    // A kill switch build has a worker, which undoes the old one, and a page that registers none.
    if (files.includes('service-worker.js') !== (page.worker || flavor.killSwitch))
      problems.push(
        page.worker || flavor.killSwitch
          ? 'service-worker.js: is missing'
          : 'service-worker.js: no page registers it',
      );
    if (page.worker && flavor.killSwitch)
      problems.push('index.html: registers the worker that is to go');
    if (files.includes('service-worker.js')) {
      const source = readFileSync(join(folder, 'service-worker.js'), 'utf8');
      const made = files.filter((path) => path.startsWith('_app/immutable/'));
      // Every phone reads the worker anew at every start of it, so it has a budget of its own.
      const budgets = JSON.parse(readFileSync(join(root, 'size-budgets.json'), 'utf8'));
      problems.push(
        ...workerProblems(
          source,
          made,
          workerStamp(folder),
          flavor.killSwitch,
          budgets.serviceWorkerGzip,
        ),
      );
    }
    if (!isPageOf(html, flavor.buildId))
      problems.push('index.html: the service worker does not see which build it is from');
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
  const problems = buildProblems(folder, name);
  if (existsSync(folder)) problems.push(...licensesProblems(folder, ownRoot()));
  return [...problems, ...announcerProblems(announcerSource())];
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
