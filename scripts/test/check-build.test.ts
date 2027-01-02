import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ANNOUNCER_HASH,
  ANNOUNCER_STYLE,
  cspDirectives,
  HEADERS,
} from '../../apps/web/config/csp.ts';
import { flavorFrom, flavorOf } from '../../apps/web/config/flavor.ts';
import type { Flavor, FlavorName } from '../../apps/web/config/flavor.ts';
import { readFloorTexts, readFlavor, withFloorTexts } from '../app-build.mjs';
import {
  announcerProblems,
  announcerSource,
  buildProblems,
  PROVEN,
  startScript,
  workerStamp,
} from '../check-build.mjs';
import { licensesText } from '../licenses-txt.mjs';

const GOOGLE = 'https://identitytoolkit.googleapis.com https://securetoken.googleapis.com';
/** The policy written out, apart from the code that makes it, in another order. */
const policy = (script: string, connect = GOOGLE): string =>
  [
    `script-src 'self' 'sha256-${createHash('sha256').update(script).digest('base64')}'`,
    "default-src 'none'",
    "style-src 'self'",
    "style-src-attr 'unsafe-hashes' 'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo='",
    "img-src blob: 'self'",
    "font-src 'self'",
    `connect-src 'self' ${connect}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types svelte-trusted-html sveltekit-trusted-url default',
  ].join('; ');

const META = /<meta http-equiv[^>]*>/;
const STATIC = join('apps', 'web', 'static');
const [START, APP, NODE, CHUNK, STYLE] = [
  '_app/immutable/entry/start.Cb7zE6lQ.js',
  '_app/immutable/entry/app.BqKqiO2R.js',
  '_app/immutable/nodes/0.CSDQhi_L.js',
  '_app/immutable/chunks/Bjy-W4x2.js',
  '_app/immutable/assets/0.C9Mp7b-w.css',
] as const;
/** A worker that keeps all hashed files, but knows no hash of the others, and the one of a kill switch. */
const WORKER = `self.a = ${JSON.stringify([START, APP, NODE, CHUNK, STYLE])};`;
const KILL = 'self.registration.unregister();';

let folder = '';
/** Writes a file of the build. */
function write(path: string, text: string): void {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
}
/** Adds to a file of the build. */
const add = (path: string, text: string) => (): void => appendFileSync(join(folder, path), text);
/** Takes a file or a folder out of the build. */
const drop = (path: string) => (): void => rmSync(join(folder, path), { recursive: true });
/** The worker of the build that is there. A test build has the texts of the test language there too. */
const workerOf = (name: FlavorName = 'production'): string =>
  `${WORKER}self.c = '${workerStamp(folder)}';${name === 'production' ? '' : "self.d = 'en-XA';"}`;
/** Changes the page of the build. */
const change = (from: string | RegExp, to: string | ((found: string) => string)) => (): void => {
  const before = readFileSync(join(folder, 'index.html'), 'utf8');
  const after = before.replace(from, typeof to === 'string' ? () => to : to);
  expect(after).not.toBe(before);
  write('index.html', after);
};
/** Moves the policy of the page. */
const movePolicy = (from: string, to: (tag: string) => string) => (): void => {
  const tag = META.exec(readFileSync(join(folder, 'index.html'), 'utf8'))?.[0] ?? '';
  change(META, '')();
  change(from, to(tag))();
};

/** Writes a whole build, as SvelteKit and the build script leave it. */
function writeBuild(
  flavor: Flavor,
  { worker = flavor.name !== 'production' && !flavor.killSwitch } = {},
): void {
  rmSync(folder, { recursive: true, force: true });
  cpSync(STATIC, folder, { recursive: true });
  const script = startScript({
    id: '1bgjb76',
    version: flavor.buildId,
    start: `/${START}`,
    app: `/${APP}`,
    worker,
  });
  const local = flavor.name === 'e2e' || flavor.name === 'dev';
  const content = policy(script, local ? `${GOOGLE} http://127.0.0.1:9099` : GOOGLE);
  const head = [
    `<meta http-equiv="content-security-policy" content="${content}">`,
    ...[START, APP, NODE, CHUNK].map((path) => `<link href="/${path}" rel="modulepreload">`),
    '',
    `<link href="/${STYLE}" rel="stylesheet">`,
  ].join('\n\t\t');
  const page = readFileSync('apps/web/src/app.html', 'utf8')
    .replace('%sveltekit.head%', () => head)
    .replace('%sveltekit.body%', () => `\n\t\t\t<script>${script}</script>\n\t\t`);
  write('index.html', page);
  write('_app/version.json', JSON.stringify({ version: flavor.buildId }));
  write(START, 'export const a = "start";');
  write(APP, 'export const a = `app`;');
  write(NODE, `const o=\`${JSON.stringify(flavor)}\`;export{o as _flavor};`);
  const own = readFileSync(join(STATIC, 'floor.js'), 'utf8');
  // By the name alone, so that a test can give the code of the app a mistake of its own.
  const texts = readFloorTexts('.', { ...flavor, pseudo: flavor.name !== 'production' });
  write('floor.js', withFloorTexts(own, texts));
  // Dexie asks in this way whether the page runs on the developer's computer.
  const dexie = 'export const a = /^(http|https):\\/\\/(localhost|127\\.0\\.0\\.1)/.test("a");';
  write(
    CHUNK,
    flavor.name === 'production' ? dexie : `${dexie} export const b = "en-XA pk-diagnostics";`,
  );
  write(STYLE, '.a { color: red; background: url(/fonts/a.woff2); }');
  if (worker) write('service-worker.js', workerOf(flavor.name));
}
const flavor = (env: string, more = {}): Flavor => readFlavor('.', { env, ...more });
const problems = (name: FlavorName = 'production'): string[] => buildProblems(folder, name);
const MESSAGES = join('apps', 'web', 'src', 'lib', 'i18n', 'messages');
/** Runs a check with a copy of the sources, which it may change. */
function withSources(check: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'pitchkin source '));
  try {
    for (const path of [
      'wrangler.jsonc',
      'size-budgets.json',
      'apps/web/src/app.html',
      MESSAGES,
      STATIC,
    ])
      cpSync(path, join(root, path), { recursive: true });
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin build '));
  writeBuild(flavor('production'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const HAS = 'index.html: line';

describe('check-build', () => {
  it.each(['production', 'staging', 'e2e'] as const)('passes a build for %s', (name) => {
    writeBuild(flavor(name));
    expect(problems(name)).toEqual([]);
    writeBuild(flavor(name), { worker: true });
    expect(problems(name)).toEqual([]);
  });

  it('wants the texts of the catalog in floor.js, in every language, and nothing else there', () => {
    const own = readFileSync(join(STATIC, 'floor.js'), 'utf8');
    const texts = readFloorTexts('.', flavor('production'));
    const [title, ...others] = texts['en'] ?? [];
    withSources((root) => {
      cpSync(join(root, MESSAGES, 'en.json'), join(root, MESSAGES, 'xx.json'));
      const wrong = 'floor.js: has other texts than the catalog; build again';
      expect(buildProblems(folder, 'production', { root })).toEqual([wrong]);
      write('floor.js', withFloorTexts(own, readFloorTexts(root, flavor('production'))));
      expect(buildProblems(folder, 'production', { root })).toEqual([]);
      expect(problems()).toEqual([wrong]);
    });
    for (const broken of [{ en: ['Other', ...others] }, { en: [title] }, { ...texts, xx: ['a'] }]) {
      write(
        'floor.js',
        own.replace(/(var texts = ).*;/, () => `var texts = ${JSON.stringify(broken)};`),
      );
      expect(problems()).toEqual(['floor.js: has other texts than the catalog; build again']);
    }
    write('floor.js', own.replace(/(var texts = .*);/, '$1, more = alert(1);'));
    expect(problems()).toEqual(['floor.js: differs from apps/web/static/floor.js']);
    write('floor.js', own.replace('window.structuredClone', 'true'));
    expect(problems()).toEqual(['floor.js: differs from apps/web/static/floor.js']);
  });

  it('wants every hashed script to be reached from the page', () => {
    const [one, two] = ['_app/immutable/chunks/AAAAAAA1.js', '_app/immutable/chunks/AAAAAAA2.js'];
    const unnamed = (path: string): string => `${path}: nothing that the page loads names it`;
    write(one, `import './AAAAAAA2.js';`);
    write(two, `import './AAAAAAA1.js';`);
    expect(problems()).toEqual([unnamed(one), unnamed(two)]);
    // A service worker lists every file of the build, which says nothing.
    writeBuild(flavor('production'), { worker: true });
    write(one, '');
    write('service-worker.js', `${workerOf()}self.b = ['${one}'];`);
    expect(problems()).toEqual([unnamed(one)]);
    add(CHUNK, `;import('./AAAAAAA1.js');`)();
    expect(problems()).toEqual([]);
  });

  describe('the texts of a screen', () => {
    const [friends, part, rest, home] = [
      '_app/immutable/nodes/5.AAAAAAA1.js',
      '_app/immutable/chunks/AAAAAAA2.js',
      '_app/immutable/chunks/AAAAAAA3.js',
      '_app/immutable/nodes/2.AAAAAAA4.js',
    ];
    const START_LACKS = (key: string): string =>
      `index.html: the first page names ${key}, but does not load its text; add the key to FIRST in catalog-plugin.ts`;
    const lacks = (what: string, key: string): string =>
      `${what} names ${key}, but nothing that loads with it has the text; import lib/i18n/rest there`;
    const TOO_MANY = (count: string, some: string): string =>
      `index.html: the first page loads ${count} that it does not name (${some}); FIRST in catalog-plugin.ts has only what it needs, and nothing there may import lib/i18n/rest`;
    beforeEach(() => {
      add(
        APP,
        `;const r={"/":[2],"/friends":[-6]};import('../nodes/2.AAAAAAA4.js');import('../nodes/5.AAAAAAA1.js');`,
      )();
      write(home, "t('groups.new');");
      add(NODE, "add({ 'groups.new': 'New group' });")();
      write(friends, "import '../chunks/AAAAAAA2.js';");
      write(part, "export const a = t('you.unsaved');");
      write(rest, "add({ 'you.unsaved': 'Not saved' });");
      add(friends, "import{b as c}from'../chunks/AAAAAAA3.js';")();
    });

    it('come with it', () => {
      expect(problems()).toEqual([]);
      // The part is no file that loads by itself, so the route answers for it.
      write(friends, "import '../chunks/AAAAAAA2.js';import('../chunks/AAAAAAA3.js');");
      expect(problems()).toEqual([lacks(`${friends}, the route /friends,`, 'you.unsaved')]);
    });

    it('come with a file that no route is', () => {
      write(friends, "import('../chunks/AAAAAAA2.js');import('../chunks/AAAAAAA3.js');");
      expect(problems()).toEqual([lacks(part, 'you.unsaved')]);
    });

    it('are there when the first page has them', () => {
      write(friends, "import '../chunks/AAAAAAA3.js';t('groups.new');");
      add(friends, "import '../chunks/AAAAAAA2.js';")();
      expect(problems()).toEqual([]);
    });

    it('go into FIRST when the first page names them', () => {
      for (const path of [NODE, home]) {
        add(path, "t('privacy.title');")();
        expect(problems()).toEqual([START_LACKS('privacy.title')]);
        write(path, readFileSync(join(folder, path), 'utf8').replace("t('privacy.title');", ''));
      }
      expect(problems()).toEqual([]);
    });

    it('are no texts when a property only has the name of one', () => {
      add(home, "const order = { 'privacy.title': 1 };t('privacy.title');")();
      expect(problems()).toEqual([START_LACKS('privacy.title')]);
      add(NODE, "add({ 'privacy.title': [{ a: 'name' }] });")();
      expect(problems()).toEqual([]);
    });

    it('come with the first page only when it names them', () => {
      add(NODE, "add({ 'you.unsaved': 'Not saved' });")();
      expect(problems()).toEqual([TOO_MANY('1 text', 'you.unsaved')]);
      add(NODE, "add({ 'you.guest': 'a', 'you.safety': 'b', 'you.privacy': 'c' });")();
      expect(problems()).toEqual([TOO_MANY('4 texts', 'you.unsaved, you.guest, you.safety, ...')]);
    });

    it('are held only while the routes can be read', () => {
      const app = readFileSync(join(folder, APP), 'utf8');
      write(APP, app.replace('"/":[2],', ''));
      expect(problems()).toEqual([
        'index.html: nobody can tell which script is the route /, so its texts are not held; read what SvelteKit writes into entry/app',
      ]);
    });
  });

  const CUT = 'app.html: must begin as APP_START in scripts/check-build.mjs does, or the policy';
  it.each<[string, string, string, string]>([
    [
      'nothing against the links that a phone makes of numbers and dates',
      '<meta name="format-detection" content="telephone=no',
      '<meta name="format-detection" content="telephone=yes',
      CUT,
    ],
    ['a tag that ends the head', '<meta name="robots"', '<p hidden></p><meta name="robots"', CUT],
    ['a script before the policy', '<title>', '<script>alert(1)</script><title>', CUT],
    [
      'a policy in <noscript>',
      '%sveltekit.head%',
      '<noscript><p>%sveltekit.head%</p></noscript>',
      CUT,
    ],
    ['a comment left open', '<title>', '<!-- <title>', CUT],
    ['no title', '<title>Pitchkin</title>', '', CUT],
    [
      'one more script',
      '</head>',
      '<script src="/more.js"></script></head>',
      'app.html: has "<script src=',
    ],
    [
      'an inline script',
      '</head>',
      '<script>alert(1)</script></head>',
      'app.html: has "<script>alert',
    ],
    [
      'tt.js that comes second',
      '<script src="/tt.js"></script>\n    <script src="/floor.js">',
      '<script src="/floor.js"></script>\n    <script src="/tt.js">',
      'app.html: has "<script src=\\"/floor.js',
    ],
    [
      'a refresh',
      '</head>',
      '<meta http-equiv="refresh" content="0;url=/a" /></head>',
      'app.html: has "<meta http-equiv=',
    ],
    ['a page inside another element', '<body>', '<body><template>', 'app.html: has "<template>'],
    ['a text in the head', '</head>', 'Hello</head>', 'app.html: has "Hello</head>"'],
    ['more after the app', '%</div>', '%</div><p>Hello</p>', 'app.html: has "<p>Hello</p>'],
  ])('refuses %s in app.html, which the page follows', (_, from, to, problem) => {
    withSources((root) => {
      const path = join(root, 'apps', 'web', 'src', 'app.html');
      const [before, page] = [path, join(folder, 'index.html')].map((file) =>
        readFileSync(file, 'utf8'),
      );
      if (before === undefined || page === undefined) throw new Error('no page');
      const after = before.replace(from, () => to);
      expect(after).not.toBe(before);
      writeFileSync(path, after);
      // The build follows the source, so the two agree and only the source is wrong.
      const [, head = ''] =
        /(<meta http-equiv[^]*stylesheet">)/.exec(page.split('<script src="/tt.js">')[0] ?? '') ??
        [];
      const [, body = ''] = /<div class="pk-root">([^]*)<\/div>/.exec(page) ?? [];
      write(
        'index.html',
        after.replace('%sveltekit.head%', () => head).replace('%sveltekit.body%', () => body),
      );
      const found = buildProblems(folder, 'production', { root }).join('\n');
      expect(found).toContain(problem);
    });
  });

  it('knows a build for another environment, whatever the folder it is in', () => {
    for (const made of ['production', 'staging', 'e2e'] as const) {
      writeBuild(flavor(made));
      for (const asked of ['production', 'staging', 'e2e'] as const)
        if (asked !== made)
          expect(problems(asked)).toContain(`_app: this is a build for ${made}, not for ${asked}`);
    }
    writeBuild(flavorFrom({}));
    for (const asked of ['production', 'staging', 'e2e'] as const)
      expect(problems(asked)).toContain(`_app: this is a build for dev, not for ${asked}`);
  });

  it.each<[string, (made: Flavor) => void, string]>([
    ['env', ({ config }) => (config.env = 'staging'), 'env'],
    ['origin', ({ config }) => (config.origin = 'https://example.com'), 'origin'],
    ['key', ({ config }) => (config.firebase.key = 'other'), 'firebase'],
    ['sign-in host', ({ config }) => (config.firebase.identity = 'https://a.example'), 'firebase'],
    ['test language', (made) => (made.pseudo = true), 'pseudo'],
    ['diagnostics', (made) => (made.diagnostics = true), 'diagnostics'],
  ])('refuses a production build with another %s', (_, set, what) => {
    const made = flavor('production');
    set(made);
    writeBuild(made);
    expect(problems()).toEqual([`_app: the code has another ${what} than a build for production`]);
  });

  it('wants the code to say once which build it is', () => {
    write(NODE, 'export const a = 1;');
    expect(problems()).toEqual([
      '_app: the code says 0 times which build it is; it must say so once',
    ]);
    writeBuild(flavor('production'));
    write(CHUNK, `export const a = '${JSON.stringify(flavor('staging'))}';`);
    expect(problems()).toContain(
      '_app: the code says 2 times which build it is; it must say so once',
    );
  });

  it('wants a kill switch build to have a worker that no page registers', () => {
    const made = flavor('production', { killSwitch: true });
    writeBuild(made);
    expect(problems()).toEqual(['service-worker.js: is missing']);
    write('service-worker.js', KILL);
    expect(problems()).toEqual([]);
    writeBuild(made, { worker: true });
    write('service-worker.js', KILL);
    expect(problems()).toEqual(['index.html: registers the worker that is to go']);
  });

  it.each(['staging', 'e2e'] as const)('passes a kill switch build for %s', (name) => {
    writeBuild(flavor(name, { killSwitch: true }));
    write('service-worker.js', KILL);
    expect(problems(name)).toEqual([]);
  });

  it('wants the test language in the worker of a test build too', () => {
    for (const name of ['staging', 'e2e'] as const) {
      writeBuild(flavor(name));
      write('service-worker.js', workerOf());
      expect(problems(name)).toEqual([
        'service-worker.js: en-XA is not there, so its ban in production proves nothing',
      ]);
    }
  });

  it('wants the worker that belongs to the build', () => {
    writeBuild(flavor('production'), { worker: true });
    write('service-worker.js', KILL);
    expect(problems()).toEqual(['service-worker.js: is the one of a kill switch']);
    writeBuild(flavor('production', { killSwitch: true }));
    write('service-worker.js', WORKER);
    expect(problems()).toEqual(['service-worker.js: does not take itself off the phone']);
  });

  it('wants a worker that keeps every hashed file, and is small and whole by itself', () => {
    writeBuild(flavor('production'), { worker: true });
    const noise = randomBytes(41 * 1024).toString('base64');
    const whole = workerOf();
    for (const [source, problem] of [
      [WORKER, 'has other hashes than the files; build again'],
      [whole.replace(APP, ''), `does not keep ${APP}, so the app would not start offline`],
      [`import './a.js';${whole}`, 'loads another file'],
      [`export * from './a.js';${whole}`, 'loads another file'],
      [`${whole}self.b = () => import('./a.js');`, 'loads another file'],
      [`${whole}importScripts('/a.js');`, 'loads another file'],
      [`${whole}self.b = 'DexieError';`, 'holds Dexie'],
      [`${whole}self.b = 'https://svelte.dev/e/effect_orphan';`, 'holds Svelte'],
      [`${whole}self.b = '${noise}';`, expect.stringMatching(/^has \d+ bytes after gzip/)],
    ] as const) {
      write('service-worker.js', source);
      const found = problems().map((text) => text.replace('service-worker.js: ', ''));
      expect(found, source.slice(-60)).toEqual([problem]);
    }
  });

  it('hashes what the worker keeps without a hash in its name, and nothing else', () => {
    const stamp = new Map(
      workerStamp(folder)
        .split(',')
        .map((entry) => entry.split(':') as [string, string]),
    );
    expect([...stamp.keys()]).toEqual(
      expect.arrayContaining(['/tt.js', '/floor.js', '/base.css', '/icons/favicon.svg']),
    );
    for (const path of ['/', '/index.html', '/_headers', '/_app/version.json', `/${APP}`])
      expect(stamp.has(path), path).toBe(false);
    const tt = readFileSync(join(folder, 'tt.js'));
    expect(stamp.get('/tt.js')).toBe(createHash('sha256').update(tt).digest('hex'));
    const before = workerStamp(folder);
    add('tt.js', ' ')();
    expect(workerStamp(folder)).not.toBe(before);
  });

  it('wants the test language in a test build of today, and refuses it in production', () => {
    for (const name of ['staging', 'e2e'] as const) {
      writeBuild(flavor(name));
      const withIt = readFileSync(join(folder, 'floor.js'), 'utf8');
      cpSync(join(STATIC, 'floor.js'), join(folder, 'floor.js'));
      write('service-worker.js', workerOf(name));
      expect(problems(name)).toEqual([
        'floor.js: has other texts than the catalog; build again',
        'floor.js: en-XA is not there, so its ban in production proves nothing',
      ]);
      writeBuild(flavor('production'));
      write('floor.js', withIt);
      expect(problems()).toEqual([
        'floor.js: has other texts than the catalog; build again',
        'floor.js: holds en-xa',
      ]);
    }
  });

  it('refuses the test language in the service worker of production', () => {
    writeBuild(flavor('production'), { worker: true });
    expect(problems()).toEqual([]);
    write('service-worker.js', workerOf('staging'));
    expect(problems()).toEqual(['service-worker.js: holds en-xa']);
  });

  it('wants test builds to hold what production must not, once they have it', () => {
    for (const name of ['staging', 'e2e'] as const) {
      writeBuild(flavor(name));
      const inApp = PROVEN.filter((mark) => mark.startsWith('_app'));
      write(CHUNK, 'export const a = "none of them";');
      expect(problems(name)).toEqual(
        inApp.map((mark) => `${mark} is not there, so its ban in production proves nothing`),
      );
      write(CHUNK, "export const a = ['en-XA', 'pk-diagnostics'];");
      expect(problems(name)).toEqual([]);
      const proven = PROVEN.filter((mark) => !inApp.includes(mark));
      expect(buildProblems(folder, name, { proven })).toEqual(
        inApp.map((mark) => `${mark} is there now; add it to PROVEN in scripts/check-build.mjs`),
      );
    }
  });

  it.each<[string, () => void, string]>([
    // The policy.
    ['no policy', change(META, ''), `${HAS} 11: has "<link href=`],
    [
      'two policies',
      change(META, (tag) => `${tag}\n\t\t${tag}`),
      `${HAS} 12: has "<meta http-equiv=`,
    ],
    [
      'a policy in the body',
      movePolicy('<body>', (tag) => `<body>${tag}`),
      `${HAS} 11: has "<link href=`,
    ],
    [
      'a tag that ends the head before the policy',
      change('<meta name="robots"', '<p hidden></p><meta name="robots"'),
      `${HAS} 7: has "<p hidden></p><meta name=`,
    ],
    [
      'a policy in a comment',
      change(META, (tag) => `<!-- ${tag} -->`),
      `${HAS} 11: has "<!-- <meta`,
    ],
    [
      'a policy in <noscript>',
      change(META, (tag) => `<noscript>${tag}</noscript>`),
      `${HAS} 11: has "<noscript>`,
    ],
    [
      'a policy in <template>',
      change(META, (tag) => `<template>${tag}</template>`),
      `${HAS} 11: has "<template>`,
    ],
    [
      'a policy that only reports',
      change('"content-security-policy"', '"content-security-policy-report-only"'),
      `${HAS} 11: has "<meta http-equiv=\\"content-security-policy-report-only`,
    ],
    [
      'a policy under another name',
      change('<meta http-equiv=', '<meta data-http-equiv='),
      `${HAS} 11: has "<meta data-http-equiv=`,
    ],
    [
      'a directive too few',
      change("base-uri 'none'; ", ''),
      'index.html: the policy lacks base-uri',
    ],
    [
      'a directive too many',
      change("base-uri 'none'; ", "base-uri 'none'; prefetch-src 'self'; "),
      'index.html: the policy has prefetch-src, which it must not',
    ],
    [
      'a directive twice, of which browsers read the first',
      change("script-src 'self'", "script-src *; script-src 'self'"),
      'index.html: the policy has script-src twice',
    ],
    [
      'a source too few',
      change("img-src blob: 'self'", "img-src 'self'"),
      'index.html: img-src lacks blob:',
    ],
    [
      'a source too many',
      change("style-src 'self'", "style-src 'self' 'unsafe-inline'"),
      "index.html: style-src has 'unsafe-inline', which it must not",
    ],
    [
      'a server of the developer in the policy',
      change(GOOGLE, `${GOOGLE} http://localhost:8787`),
      'index.html: connect-src has http://localhost:8787, which it must not',
    ],
    [
      'the hash of a script that the page does not have',
      change("script-src 'self'", `script-src 'self' 'sha256-${'A'.repeat(43)}='`),
      `index.html: script-src has 'sha256-${'A'.repeat(43)}=', which it must not`,
    ],
    [
      'no hash for the script that starts the app',
      change(/(script-src 'self') 'sha256-[^']*'/, "script-src 'self'"),
      'index.html: script-src lacks the hash of the script that starts the app',
    ],
    [
      'another start script than its hash',
      change('version: "', 'version: "9.'),
      'index.html: script-src lacks the hash of the script that starts the app',
    ],
    [
      'another start script',
      change('const element', 'const elemenT'),
      `${HAS} 36: has "const elemenT`,
    ],

    // What else the page may not hold.
    [
      'an inline handler',
      change('<div class="pk-root"', '<div onclick="x()" class="pk-root"'),
      'has "<div onclick=',
    ],
    [
      'one more inline script',
      change('</body>', '<script>alert(1)</script></body>'),
      'has "<script>alert(1)</script></body>"',
    ],
    [
      'a script from elsewhere',
      change('</body>', '<script src="https://evil.example/x.js"></script></body>'),
      'has "<script src=\\"https://evil.example/x.js',
    ],
    [
      'a data: script',
      change('</body>', '<script src="data:text/javascript,1"></script></body>'),
      'has "<script src=\\"data:text',
    ],
    [
      'a data: script, spelled with an entity',
      change('</body>', '<script src="data&colon;text/javascript,1"></script></body>'),
      'has "<script src=\\"data&colon;text',
    ],
    [
      'a style sheet before the policy',
      change(
        '<meta http-equiv',
        '<link rel="stylesheet" href="https://evil.example/a.css"><meta http-equiv',
      ),
      'has "<link rel=\\"stylesheet\\" href=\\"https://evil.example/a.css',
    ],
    [
      'a preload before the policy',
      change(
        '<meta http-equiv',
        '<link rel="preload" as="image" href="https://evil.example/a.png"><meta http-equiv',
      ),
      'has "<link rel=\\"preload\\" as=\\"image\\"',
    ],
    [
      'a <style> element',
      change('</head>', '<style>body{color:red}</style></head>'),
      'has "<style>body',
    ],
    [
      'a style after a slash',
      change('<div class', '<div/style="color:red" class'),
      'has "<div/style=',
    ],
    [
      'a STYLE after a line break',
      change('<div class', '<div\nSTYLE="color:red" class'),
      'has "<div"',
    ],
    [
      'a <base>',
      change('<title>', '<base href="https://evil.example/"><title>'),
      'has "<base href=',
    ],
    [
      'a refresh',
      change('<title>', '<meta http-equiv="refresh" content="0;url=https://evil.example"><title>'),
      'has "<meta http-equiv=\\"refresh',
    ],
    [
      'tags that a preview reads',
      change('<title>', '<meta name="twitter:title" content="Trip"><title>'),
      'has "<meta name=\\"twitter:title',
    ],
    [
      'no word to robots',
      change('<meta name="robots" content="noindex, nofollow" />', ''),
      `${HAS} 7: has "<meta property=`,
    ],
    ['another title', change('<title>Pitchkin', '<title>Trip to Rome'), 'has "<title>Trip to Rome'],
    [
      'tt.js that runs late',
      change('<script src="/tt.js"', '<script defer src="/tt.js"'),
      'has "<script defer',
    ],
    [
      'no tag for floor.js',
      change('<script src="/floor.js"></script>', ''),
      'where app.html has "<script src=\\"/floor.js',
    ],
    ['more after its end', change('</html>\n', '</html>\n<p>'), 'has "<p>" after its end'],
    [
      'a file to load first that is not there',
      drop(CHUNK),
      `index.html: names /${CHUNK}, which is not in the build`,
    ],

    // Files.
    [
      'a source map',
      () => write(`${APP}.map`, '{"sources":["../../secret.ts"]}'),
      `${APP}.map: is not a file that a build may hold`,
    ],
    [
      'the name of a source map',
      add(CHUNK, '\n//# sourceMappingURL=a.js.map'),
      `${CHUNK}: names a source map`,
    ],
    [
      'a second page',
      () => write('help.html', '<!doctype html><script>alert(1)</script>'),
      'help.html: is not a file that a build may hold',
    ],
    [
      'an icon that is not in the sources',
      () => write('icons/a.svg', '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>'),
      'icons/a.svg: is not in apps/web/static',
    ],
    ['a leftover', () => write('notes.bak', 'a'), 'notes.bak: is not a file that a build may hold'],
    [
      '_redirects',
      () => write('_redirects', '/* https://evil.example 302'),
      '_redirects: is not a file',
    ],
    ['_worker.js', () => write('_worker.js', 'export default {}'), '_worker.js: is not a file'],
    [
      'a script without a hash',
      () => write('_app/immutable/x.js', ''),
      '_app/immutable/x.js: is not a file',
    ],
    ['no tt.js', drop('tt.js'), 'tt.js: is missing'],
    ['an empty tt.js', () => write('tt.js', ''), 'tt.js: differs from apps/web/static/tt.js'],
    [
      'a tt.js that lets everything through',
      () => write('tt.js', 'trustedTypes.createPolicy("default",{createHTML:(s)=>s})'),
      'tt.js: differs from apps/web/static/tt.js',
    ],
    ['no floor.js', drop('floor.js'), 'floor.js: is missing'],
    ['no base.css', drop('base.css'), 'base.css: is missing'],
    ['no app', drop('_app'), `index.html: names /${START}, which is not in the build`],
    [
      'one more header',
      add('_headers', '/api/*\n  Access-Control-Allow-Origin: *\n'),
      '_headers: differs from apps/web/static/_headers',
    ],
    [
      'headers with other line ends',
      () => write('_headers', HEADERS.replaceAll('\n', '\r\n')),
      '_headers: differs from apps/web/static/_headers',
    ],
    ['no headers', drop('_headers'), '_headers: is missing'],
    [
      'other words to robots',
      () => write('robots.txt', ''),
      'robots.txt: differs from apps/web/static/robots.txt',
    ],
    [
      'another version for SvelteKit to poll',
      () => write('_app/version.json', '{"version":"1"}'),
      '_app/version.json: does not hold the version of the page',
    ],
    [
      'a worker that no page registers',
      () => write('service-worker.js', ''),
      'service-worker.js: no page registers it',
    ],

    // Style sheets.
    [
      'an @import',
      add(STYLE, '@import url(https://evil.example/a.css);'),
      `${STYLE}: has an @import`,
    ],
    [
      'a picture from elsewhere',
      add(STYLE, 'a{background:url("//evil.example/a.png")}'),
      `${STYLE}: loads //evil.example/a.png from elsewhere`,
    ],
    [
      'a data: picture',
      add(STYLE, 'a{background:url(data:image/png,x)}'),
      `${STYLE}: has a data: address`,
    ],
    [
      'an escaped data: picture',
      add(STYLE, 'a{background:url(d\\61ta:image/png,x)}'),
      `${STYLE}: has a data: address`,
    ],
    [
      'a changed base.css',
      add('base.css', '@import url(https://evil.example/a.css);'),
      'base.css: differs from',
    ],

    // What the code may not hold.
    ...(
      [
        [
          'a data: script',
          'import("data:text/javascript,1")',
          'has a data:text/javascript, address',
        ],
        ['a javascript: address', '"javascript:alert(1)"', 'has a javascript: address'],
        ['the emulator', '"http://localhost:9099/x"', 'holds localhost:9099'],
        ['the emulator, its port added later', '"http://127.0.0.1:"+9099', 'holds 127.0.0.1:9099'],
        [
          'the emulator at a short address',
          '"http://127.1:9199/identitytoolkit"',
          'holds 127.1:9199',
        ],
        ['the emulator, encoded', '"127.0.0.1%3A9099"', 'holds 127.0.0.1:9099'],
        ['the emulator at an IPv6 address', '"http://[::1]:9099"', 'holds [::1]'],
        ['the project of the emulator', '"demo-pitchkin"', 'holds demo-pitchkin'],
        ['the local Worker', '"http://localhost:8787/api"', 'holds localhost:8787'],
        ['the local app', '"http://localhost:5173"', 'holds localhost:5173'],
        [
          'the address of staging',
          '"https://app.pitchkin-staging.workers.dev"',
          'holds app.pitchkin-staging.workers.dev',
        ],
        ['the test language', "'en-XA'", 'holds en-xa'],
        ['the test language in two', '"en"+"-XA"', 'holds en-xa'],
        ['the test language in lower case', '"en-xa"', 'holds en-xa'],
        ['the test language, escaped', '"en\\u002dXA"', 'holds en-xa'],
        ['another test language', '"ar-XB"', 'holds ar-xb'],
        ['the diagnostics screen', '`<div class="pk-diagnostics">`', 'holds pk-diagnostics'],
        ['the diagnostics screen in two', '"pk-"+"diagnostics"', 'holds pk-diagnostics'],
        ['the diagnostics screen, put together', '`pk-${"diag"}nostics`', 'holds pk-diagnostics'],
      ] as const
    ).map(([what, code, problem]): [string, () => void, string] => [
      what,
      add(CHUNK, `\nf(${code});`),
      `${CHUNK}: ${problem}`,
    ]),
  ])('refuses %s', (_, breakIt, problem) => {
    breakIt();
    const found = problems();
    expect(
      found.some((line) => line.includes(problem)),
      `${problem}\nin\n${found.join('\n')}`,
    ).toBe(true);
  });

  it.each<[string, string, string]>([
    ['a script', '<script>alert(1)</script>', 'has <script>'],
    ['another page', '<foreignObject></foreignObject>', 'has <foreignObject>'],
    ['a handler', '<path onload="alert(1)"/>', 'has the attribute onload'],
    ['a style', '<path style="fill:red"/>', 'has the attribute style'],
    [
      'a link',
      '<use href="https://evil.example/a.svg#a"/>',
      'has href="https://evil.example/a.svg#a", which leads outside',
    ],
    [
      'an old link',
      '<use xlink:href="//evil.example"/>',
      'has xlink:href="//evil.example", which leads outside',
    ],
    [
      'a fill from elsewhere',
      '<path fill="url(https://evil.example/#a)"/>',
      'has fill="url(https://evil.example/#a)", which leads outside',
    ],
    ['an entity', '<path d="&a;"/>', 'has "<path d='],
    ['a doctype', '<!DOCTYPE svg [<!ENTITY a "b">]>', 'has "<!DOCTYPE svg'],
  ])('refuses %s in an SVG file, also in one of the sources', (_, piece, problem) => {
    withSources((root) => {
      const svg = (text: string): string =>
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><!-- a --><path fill="url(#a)" d="M0 0"/>\n${text}</svg>\n`;
      const both = (text: string): void => {
        mkdirSync(join(root, STATIC, 'icons'), { recursive: true });
        writeFileSync(join(root, STATIC, 'icons', 'a.svg'), text);
        write('icons/a.svg', text);
      };
      both(svg(''));
      expect(buildProblems(folder, 'production', { root })).toEqual([]);
      both(svg(piece));
      const [found = '', ...others] = buildProblems(folder, 'production', { root });
      expect(found).toContain(`icons/a.svg: ${problem}`);
      expect(others).toEqual([]);
    });
  });

  it('takes the limit of the service worker from size-budgets.json, and fails without one', () => {
    withSources((root) => {
      writeBuild(flavor('production'), { worker: true });
      const size = gzipSync(readFileSync(join(folder, 'service-worker.js')), { level: 9 }).length;
      const found = (budgets: object): string[] => {
        writeFileSync(join(root, 'size-budgets.json'), JSON.stringify(budgets));
        return buildProblems(folder, 'production', { root });
      };
      expect(found({ serviceWorkerGzip: size })).toEqual([]);
      expect(found({ serviceWorkerGzip: size - 1 })).toEqual([
        `service-worker.js: has ${size} bytes after gzip; size-budgets.json allows ${size - 1}`,
      ]);
      expect(found({})).toEqual([
        `service-worker.js: has ${size} bytes after gzip; size-budgets.json allows undefined`,
      ]);
    });
  });

  it('says so when there is no build', () => {
    expect(buildProblems(join(folder, 'none'), 'production')).toEqual([
      'there is no build here; run npm run build first',
    ]);
  });

  it('takes the folder and the environment, and fails the command on a problem', () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['scripts/check-build.mjs', ...args], { encoding: 'utf8' });
    // The list of what ships is beside the build, so this one gets a folder of its own around it.
    const around = mkdtempSync(join(tmpdir(), 'pitchkin shipped '));
    try {
      const own = join(around, 'build');
      cpSync(folder, own, { recursive: true });
      const bare = run(own, '--env', 'production');
      expect(bare.status).toBe(1);
      expect(bare.stderr).toContain('check-build: licenses.txt: is missing; build again');
      const keys = ['svelte', 'dexie', 'valibot', '@fontsource-variable/bricolage-grotesque'];
      const places = keys.map((name) => `node_modules/${name}`);
      mkdirSync(join(around, '.svelte-kit', 'shipped'), { recursive: true });
      writeFileSync(join(around, '.svelte-kit', 'shipped', 'build.json'), JSON.stringify(places));
      writeFileSync(join(own, 'licenses.txt'), licensesText('.', places));
      const good = run(own, '--env', 'production');
      expect([good.status, good.stdout.trim()]).toEqual([0, 'check-build: ok']);
      writeFileSync(join(own, 'x.txt'), 'a');
      const bad = run(own, '--env', 'production');
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain('check-build: x.txt: is not a file that a build may hold');
    } finally {
      rmSync(around, { recursive: true, force: true });
    }
    for (const args of [
      [folder],
      [folder, '--env', 'live'],
      ['--env', 'e2e'],
      [folder, folder, '--env', 'e2e'],
    ])
      expect(run(...args).status, args.join(' ')).toBe(1);
  });
});

describe('the policy', () => {
  it('adds the sign-in emulator for local flavors only, and nothing else', () => {
    const vars = { ENVIRONMENT: 'dev', APP_ORIGIN: 'http://localhost:5173', FIREBASE_API_KEY: '' };
    const of = (name: FlavorName) =>
      cspDirectives(flavorOf(name, vars, { version: '1.0.0', build: 'a' }));
    expect(of('staging')).toEqual(of('production'));
    for (const directives of [of('e2e'), cspDirectives(flavorFrom({}))])
      expect(directives).toEqual({
        ...of('production'),
        'connect-src': [...(of('production')['connect-src'] ?? []), 'http://127.0.0.1:9099'],
      });
  });

  it('serves the headers that the check knows', () => {
    expect(readFileSync('apps/web/static/_headers', 'utf8')).toBe(HEADERS);
    expect(readFileSync('apps/web/static/robots.txt', 'utf8')).toBe('User-agent: *\nDisallow: /\n');
  });
});

describe('the one style that the policy allows', () => {
  const source = announcerSource();

  it('is the one that SvelteKit writes', () => {
    expect(announcerProblems(source)).toEqual([]);
    expect(source).toContain(ANNOUNCER_STYLE);
  });

  it('fails when its text changes by one letter, or is gone', () => {
    expect(announcerProblems(source.replace('width: 1px', 'width: 2px'))).toEqual([
      "SvelteKit's route announcer has another style now; its new hash belongs in apps/web/config/csp.ts, once somebody has looked at it",
    ]);
    expect(announcerProblems(source.replace('svelte-announcer', 'other'))).toHaveLength(1);
  });

  it('fails when the hash is not the hash of the text', () => {
    expect(announcerProblems(source, { hash: `${ANNOUNCER_HASH.slice(0, -2)}A=` })).toEqual([
      'ANNOUNCER_HASH in apps/web/config/csp.ts is not the hash of ANNOUNCER_STYLE',
    ]);
  });
});
