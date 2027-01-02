import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS, budgetLines, figuresOf, sizeProblems } from '../size-check.mjs';

const KIT = join('apps', 'web', '.svelte-kit', 'output');
const BUILD = join('apps', 'web', 'build');
const IMMUTABLE = '_app/immutable';

let root = '';
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), 'pitchkin sizes '))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Writes a file of the repository. */
function write(path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}
/** Text that gzip cannot make much smaller, so that every file counts. */
const noise = (bytes: number): string => randomBytes(bytes).toString('base64');
const gzip = (path: string): number =>
  gzipSync(readFileSync(join(root, BUILD, path)), { level: 9 }).length;
const sum = (...paths: string[]): number =>
  paths.reduce((total, path) => total + gzip(`${IMMUTABLE}/${path}`), 0);

/** One script of the build: what the manifest says of it. */
type Chunk = { file: string; name?: string; imports?: string[]; dynamicImports?: string[] };
/** An app with the page `/` and two more, which share a chunk with each other or with the shell. */
const CHUNKS: Record<string, Chunk> = {
  start: { file: 'entry/start.js', name: 'entry/start', imports: ['_base'] },
  app: { file: 'entry/app.js', name: 'entry/app', dynamicImports: ['n0', 'n1', 'n2', 'n3', 'n4'] },
  _base: { file: 'chunks/base.js', imports: ['start'] },
  _deep: { file: 'chunks/deep.js' },
  _both: { file: 'chunks/both.js', imports: ['_base'] },
  _lazy: { file: 'chunks/lazy.js' },
  n0: { file: 'nodes/0.js', name: 'nodes/0', imports: ['_base'] },
  n1: { file: 'nodes/1.js', name: 'nodes/1' },
  n2: { file: 'nodes/2.js', name: 'nodes/2', imports: ['_deep'], dynamicImports: ['_lazy'] },
  n3: { file: 'nodes/3.js', name: 'nodes/3', imports: ['_both', '_deep'] },
  n4: { file: 'nodes/4.js', name: 'nodes/4', imports: ['_both'] },
  n5: { file: 'nodes/5.js', name: 'nodes/5' },
};
const SHELL = ['entry/start.js', 'entry/app.js', 'chunks/base.js', 'chunks/deep.js'];
const NODES = ['nodes/0.js', 'nodes/1.js', 'nodes/2.js'];

const ROUTES = `[
  { id: '/', page: { layouts: [0,], errors: [1,], leaf: 2 } },
  { id: '/a', page: { layouts: [0,5,], errors: [1,,], leaf: 3 } },
  { id: '/b', page: { layouts: [0,], errors: [1,], leaf: 4 } },
  { id: '/api', page: null },
]`;

/** Writes that app as a build leaves it. */
function writeApp(routes = ROUTES, lost: string[] = []): void {
  const manifest = Object.entries(CHUNKS).flatMap(([key, chunk]) => {
    write(join(BUILD, IMMUTABLE, chunk.file), noise(300));
    return lost.includes(key) ? [] : [[key, { ...chunk, file: `${IMMUTABLE}/${chunk.file}` }]];
  });
  write(join(KIT, 'client/.vite/manifest.json'), JSON.stringify(Object.fromEntries(manifest)));
  write(join(KIT, 'server/manifest-full.js'), `export const manifest = { routes: ${routes} };`);
  write(
    join(BUILD, 'index.html'),
    `<link href="/${IMMUTABLE}/entry/start.js" rel="modulepreload"><script src="/tt.js"></script>
     <script>import("/${IMMUTABLE}/entry/start.js"); import("/${IMMUTABLE}/entry/app.js");
     const script_url = '/service-worker.js';</script>`,
  );
  write(join(BUILD, 'tt.js'), noise(100));
  write(join(BUILD, 'service-worker.js'), noise(500));
  // Text that the levels of gzip make differently small.
  write(
    join(BUILD, 'base.css'),
    Array.from({ length: 900 }, (_, at) => `.a${(at * 7919) % 997}{top:${at % 13}px}`).join(''),
  );
  write(join(BUILD, `${IMMUTABLE}/assets/a.css`), noise(60));
  write(join(BUILD, `${IMMUTABLE}/assets/a.woff2`), noise(200));
  write(join(BUILD, 'fonts/b.woff2'), noise(400));
  write(join(BUILD, 'licenses.txt'), noise(900));
  write(join(BUILD, 'icons/icon-512.png'), noise(900));
  write(join(BUILD, '_headers'), noise(900));
}
/** Measures it: the bytes by name. */
const measured = async (): Promise<Record<string, number>> =>
  Object.fromEntries((await figuresOf(root)).map(({ name, bytes }) => [name, bytes]));

describe('size-check', () => {
  it('counts for the shell what the page names and what its nodes import, each file once', async () => {
    writeApp();
    expect((await measured())['shellJsGzip']).toBe(sum(...SHELL, ...NODES) + gzip('tt.js'));
  });

  it('gives the route that adds most, without what the shell has already', async () => {
    writeApp();
    write(join(BUILD, IMMUTABLE, 'nodes/3.js'), noise(2_000));
    const figure = (await figuresOf(root)).find(({ name }) => name === 'routeChunkGzip');
    expect(figure).toEqual({
      name: 'routeChunkGzip',
      bytes: sum('nodes/3.js', 'nodes/5.js', 'chunks/both.js'),
      of: '/a',
    });
    write(join(BUILD, IMMUTABLE, 'nodes/4.js'), noise(4_000));
    expect((await figuresOf(root)).find(({ name }) => name === 'routeChunkGzip')?.of).toBe('/b');
  });

  it('measures the styles, the worker, the fonts, and what the worker keeps', async () => {
    writeApp();
    const bytes = (path: string): number => readFileSync(join(root, BUILD, path)).length;
    const scripts = Object.values(CHUNKS).map(({ file }) => bytes(`${IMMUTABLE}/${file}`));
    const others = ['index.html', 'tt.js', 'base.css', 'fonts/b.woff2'].map(bytes);
    const assets = ['a.css', 'a.woff2'].map((name) => bytes(`${IMMUTABLE}/assets/${name}`));
    expect(await measured()).toMatchObject({
      cssGzip: gzip('base.css') + gzip(`${IMMUTABLE}/assets/a.css`),
      serviceWorkerGzip: gzip('service-worker.js'),
      precache: [...scripts, ...others, ...assets].reduce((total, size) => total + size, 0),
      fontFiles: 2,
      fontFile: bytes('fonts/b.woff2'),
    });
  });

  it('measures every figure that has a budget', async () => {
    writeApp();
    expect((await figuresOf(root)).map(({ name }) => name)).toEqual(BUDGETS);
  });

  it('refuses an app that is not built, and a manifest that is of another build', async () => {
    await expect(figuresOf(root)).rejects.toThrow('Run npm run build first.');
    writeApp();
    rmSync(join(root, BUILD, IMMUTABLE, 'nodes/4.js'));
    await expect(figuresOf(root)).rejects.toThrow(
      `${IMMUTABLE}/nodes/4.js is not in apps/web/build, which is of another build. Run npm run build again.`,
    );
  });

  it('refuses a page that names a script which is not there, and an app without its first page', async () => {
    writeApp();
    rmSync(join(root, BUILD, 'tt.js'));
    await expect(figuresOf(root)).rejects.toThrow('index.html names tt.js, which is not there');
    // Node keeps a module that it has read, so the other routes need a folder of their own.
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), 'pitchkin sizes '));
    writeApp("[{ id: '/a', page: { layouts: [0,], errors: [1,], leaf: 3 } }]");
    await expect(figuresOf(root)).rejects.toThrow('there is no route /');
  });

  it('refuses a manifest that lacks an imported script or the node of a route', async () => {
    writeApp(ROUTES, ['_both']);
    await expect(figuresOf(root)).rejects.toThrow(
      `the manifest has no _both, which ${IMMUTABLE}/nodes/3.js imports`,
    );
    writeApp(ROUTES, ['n4']);
    await expect(figuresOf(root)).rejects.toThrow('the manifest has no node 4 of /b');
  });

  it('refuses a page that names no script, or not the two that start the app', async () => {
    writeApp();
    const page = readFileSync(join(root, BUILD, 'index.html'), 'utf8');
    for (const [text, name] of [
      ['<p>a</p>', 'entry/start'],
      [page.replaceAll('"/_app', '"./_app'), 'entry/start'],
      [page.replace(`"/${IMMUTABLE}/entry/app.js"`, 'a'), 'entry/app'],
    ] as const) {
      write(join(BUILD, 'index.html'), text);
      await expect(figuresOf(root), text).rejects.toThrow(
        `index.html does not name the script ${name}`,
      );
    }
  });

  it('reads the scripts of a page in single quotes as well', async () => {
    writeApp();
    const before = (await measured())['shellJsGzip'];
    const page = readFileSync(join(root, BUILD, 'index.html'), 'utf8');
    write(join(BUILD, 'index.html'), page.replaceAll('"', "'"));
    expect((await measured())['shellJsGzip']).toBe(before);
  });

  it('passes a figure at its budget, and names one that is a byte above', () => {
    const at = [{ name: 'cssGzip', bytes: 100 }];
    expect(sizeProblems(at, { cssGzip: 100 })).toEqual([]);
    expect(sizeProblems(at, { cssGzip: 99 })).toEqual([
      'cssGzip is 100, 1 above its budget of 99 in size-budgets.json',
    ]);
    const route = [{ name: 'routeChunkGzip', bytes: 100, of: '/a' }];
    expect(sizeProblems(route, { routeChunkGzip: 90 })).toEqual([
      'routeChunkGzip (/a) is 100, 10 above its budget of 90 in size-budgets.json',
    ]);
  });

  it('refuses a budget that is missing or no number', () => {
    const at = [{ name: 'cssGzip', bytes: 100 }];
    for (const budgets of [{}, { cssGzip: '200' }, { cssGzip: 0 }, { cssGzip: 200.5 }])
      expect(sizeProblems(at, budgets)).toEqual([
        'size-budgets.json: cssGzip is not a whole number above 0',
      ]);
  });

  it('prints a line for every figure', () => {
    const figures = [
      { name: 'cssGzip', bytes: 100 },
      { name: 'fontFile', bytes: 5, of: 'a.woff2' },
    ];
    expect(budgetLines(figures, { cssGzip: 200 })).toEqual([
      'cssGzip 100 of 200',
      'fontFile 5 of no budget (a.woff2)',
    ]);
  });

  it('has the limits of the design, beside the two of the Worker', () => {
    const { $comment, workerUpload, workerGzip, ...own } = JSON.parse(
      readFileSync('size-budgets.json', 'utf8'),
    ) as Record<string, unknown>;
    expect($comment).toContain("the Worker's two are its size of that day plus 15%");
    expect([workerUpload, workerGzip]).toEqual([1_397_760, 303_104]);
    expect(own).toEqual({
      shellJsGzip: 153_600,
      routeChunkGzip: 81_920,
      cssGzip: 20_480,
      serviceWorkerGzip: 40_960,
      precache: 2_097_152,
      fontFiles: 2,
      fontFile: 61_440,
    });
    expect(Object.keys(own)).toEqual(BUDGETS);
  });
});
