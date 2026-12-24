import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ANNOUNCER_HASH,
  ANNOUNCER_STYLE,
  cspDirectives,
  HEADERS,
} from '../../apps/web/config/csp.ts';
import { flavorFrom, flavorOf } from '../../apps/web/config/flavor.ts';
import type { FlavorName } from '../../apps/web/config/flavor.ts';
import { announcerProblems, announcerSource, buildProblems } from '../check-build.mjs';

const SCRIPT_HASH = "'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='";
const GOOGLE = 'https://identitytoolkit.googleapis.com https://securetoken.googleapis.com';
/** The policy written out, apart from the code that makes it, in another order. */
const policy = (connect = GOOGLE): string =>
  [
    "script-src 'self' " + SCRIPT_HASH,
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
const meta = (content: string): string =>
  `<meta http-equiv="content-security-policy" content="${content}">`;
const page = (content = policy()): string => `<!doctype html>
<html lang="en">
  <head>
    <title>Pitchkin</title>
    <meta property="og:title" content="Pitchkin" />
    <meta property="og:description" content="Share costs with friends." />
    ${meta(content)}
    <script src="/tt.js"></script>
    <script src="/floor.js"></script>
    <link rel="stylesheet" href="/base.css" />
  </head>
  <body><div class="pk-root"><script>start()</script></div></body>
</html>
`;

let folder = '';
/** Writes a file of the build. */
function write(path: string, text: string): void {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
}
/** Changes the page of the build. */
function change(from: string, to: string): void {
  const before = readFileSync(join(folder, 'index.html'), 'utf8');
  expect(before).toContain(from);
  write(
    'index.html',
    before.replace(from, () => to),
  );
}
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin build '));
  write('index.html', page());
  write('_headers', HEADERS);
  write('_app/immutable/assets/0.css', '.a { color: red; }');
  write('_app/immutable/entry/app.js', 'const dexie = "http://localhost/";');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('check-build', () => {
  it('passes a build that is as it must be, whatever the order of the directives', () => {
    expect(buildProblems(folder, 'production')).toEqual([]);
    expect(buildProblems(folder, 'staging')).toEqual([]);
  });

  it('passes the emulator in an e2e build only', () => {
    write('index.html', page(policy(`${GOOGLE} http://127.0.0.1:9099`)));
    write(
      '_app/immutable/entry/app.js',
      'const base = "http://127.0.0.1:9099/x", s = "pk-diagnostics", l = "en-XA";',
    );
    expect(buildProblems(folder, 'e2e')).toEqual([]);
    const problems = buildProblems(folder, 'production');
    expect(problems).toContain('index.html: the policy names 127.0.0.1');
    expect(problems).toContain('_app/immutable/entry/app.js: holds :9099');
    expect(problems).toContain('_app/immutable/entry/app.js: holds en-XA');
    expect(problems).toContain('_app/immutable/entry/app.js: holds pk-diagnostics');
    expect(buildProblems(folder, 'staging')).toEqual([
      'index.html: connect-src has http://127.0.0.1:9099, which it must not',
    ]);
  });

  it.each<[string, () => void, string]>([
    [
      'no policy',
      () => change(meta(policy()), ''),
      'index.html: 0 policies in a meta tag; there must be exactly one',
    ],
    [
      'two policies',
      () => change(meta(policy()), meta(policy()) + meta(policy()).toUpperCase()),
      'index.html: 2 policies in a meta tag; there must be exactly one',
    ],
    [
      'a directive too few',
      () => change("base-uri 'none'; ", ''),
      'index.html: the policy lacks base-uri',
    ],
    [
      'a directive too many',
      () => change("base-uri 'none'; ", "base-uri 'none'; prefetch-src 'self'; "),
      'index.html: the policy has prefetch-src, which it must not',
    ],
    [
      'a directive twice, of which browsers read the first',
      () => change("script-src 'self'", "script-src *; script-src 'self'"),
      'index.html: the policy has script-src twice',
    ],
    [
      'a source too few',
      () => change("img-src blob: 'self'", "img-src 'self'"),
      'index.html: img-src lacks blob:',
    ],
    [
      'a source too many',
      () => change("style-src 'self'", "style-src 'self' 'unsafe-inline'"),
      "index.html: style-src has 'unsafe-inline', which it must not",
    ],
    [
      'a hash outside script-src',
      () => change("style-src 'self'", `style-src 'self' ${SCRIPT_HASH}`),
      `index.html: style-src has ${SCRIPT_HASH}, which it must not`,
    ],
    [
      'no hash for the script that starts the app',
      () => change(` ${SCRIPT_HASH}`, ''),
      'index.html: script-src has no hash of a script',
    ],
    [
      'tt.js missing',
      () => change('<script src="/tt.js"></script>', ''),
      'index.html: the first script must be <script src="/tt.js">',
    ],
    [
      'tt.js that runs late',
      () => change('<script src="/tt.js">', '<script defer src="/tt.js">'),
      'index.html: the first script must be <script src="/tt.js">',
    ],
    [
      'floor.js missing',
      () => change('<script src="/floor.js"></script>', ''),
      'index.html: the second script must be <script src="/floor.js">',
    ],
    [
      'tt.js before the policy',
      () => {
        change('<script src="/tt.js"></script>', '');
        change('<meta http-equiv', '<script src="/tt.js"></script><meta http-equiv');
      },
      'index.html: /tt.js comes before the policy',
    ],
    [
      'floor.js before the policy',
      () => {
        change('<script src="/tt.js"></script>', '');
        change('<script src="/floor.js"></script>', '');
        change(
          '<meta http-equiv',
          '<script src="/tt.js"></script><script src="/floor.js"></script><meta http-equiv',
        );
      },
      'index.html: /floor.js comes before the policy',
    ],
    [
      'a style attribute',
      () => change('<div class', '<div style="color: red" class'),
      'index.html: has a style attribute',
    ],
    [
      'a data: address in the page',
      () => change('/base.css', 'data:text/css,a'),
      'index.html: has a data: address',
    ],
    [
      'a data: address in a style sheet',
      () => write('_app/immutable/assets/1.css', 'a { background: url(data:image/png;base64,x); }'),
      '_app/immutable/assets/1.css: has a data: address',
    ],
    [
      'another title',
      () => change('<title>Pitchkin</title>', '<title>Trip to Rome</title>'),
      'index.html: must hold <title>Pitchkin</title> once',
    ],
    [
      'another title for links',
      () => change('og:title" content="Pitchkin"', 'og:title" content="Rome"'),
      'index.html: must hold <meta property="og:title" content="Pitchkin" /> once',
    ],
    [
      'another description for links',
      () => change('Share costs with friends.', 'Rome'),
      'index.html: must hold <meta property="og:description" content="Share costs with friends." /> once',
    ],
    [
      'one more og: tag',
      () => change('<title>', '<meta property="og:image" content="x" /><title>'),
      'index.html: has 3 og: tags; there must be 2',
    ],
    [
      'other headers',
      () => write('_headers', HEADERS.replace('DENY', 'SAMEORIGIN')),
      '_headers: differs from HEADERS in apps/web/config/csp.ts',
    ],
    [
      'no headers',
      () => rmSync(join(folder, '_headers')),
      '_headers: differs from HEADERS in apps/web/config/csp.ts',
    ],
    [
      'localhost in the policy',
      () => change(`'self' ${GOOGLE}`, `'self' ${GOOGLE} http://localhost:8787`),
      'index.html: the policy names localhost',
    ],
    ...[':9099', 'demo-pitchkin', 'en-XA', 'pk-diagnostics'].map(
      (text): [string, () => void, string] => [
        `${text} in a file`,
        () => write('deep/er/x.json', `{ "a": "${text}" }`),
        `deep/er/x.json: holds ${text}`,
      ],
    ),
  ])('refuses %s', (_, breakIt, problem) => {
    breakIt();
    expect(buildProblems(folder, 'production')).toContain(problem);
  });

  it('says so when there is no build', () => {
    expect(buildProblems(join(folder, 'none'), 'production')).toEqual([
      'there is no build here; run npm run build first',
    ]);
  });

  it('takes the folder and the environment, and fails the command on a problem', () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['scripts/check-build.mjs', ...args], { encoding: 'utf8' });
    const good = run(folder, '--env', 'production');
    expect([good.status, good.stdout.trim()]).toEqual([0, 'check-build: ok']);
    write('x.txt', 'demo-pitchkin');
    const bad = run(folder, '--env', 'production');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('check-build: x.txt: holds demo-pitchkin');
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
