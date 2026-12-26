import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { build, type BuildOptions } from 'vite';
import { modulesPlugin } from '../../apps/web/config/modules-plugin.ts';
import { ownRoot } from '../lib/git.mjs';
import {
  licensesProblems,
  licensesText,
  packagesOf,
  workerModules,
  writeLicenses,
} from '../licenses-txt.mjs';

let root = '';
beforeEach(() => void (root = realpathSync(mkdtempSync(join(tmpdir(), 'pitchkin licenses ')))));
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

/** Writes a file of the repository. */
function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
const FONT = 'node_modules/@fontsource-variable/a-font';
/** The packages of the sample, by their place: version, license and files. */
const PACKAGES: Record<string, { version: string; license: string; dev?: true; files: string[] }> =
  {
    'node_modules/svelte': { version: '5.0.0', license: 'MIT', files: ['LICENSE.md'] },
    'node_modules/dexie': { version: '4.0.0', license: 'Apache-2.0', files: ['LICENSE', 'NOTICE'] },
    'node_modules/valibot': { version: '1.0.0', license: 'MIT', files: ['license'] },
    'node_modules/tslib': { version: '2.0.0', license: '0BSD', files: ['LICENSE.txt'] },
    'node_modules/tsyringe/node_modules/tslib': {
      version: '1.0.0',
      license: '0BSD',
      files: ['CopyrightNotice.txt', 'LICENSE.txt'],
    },
    [FONT]: { version: '3.0.0', license: 'OFL-1.1', files: ['LICENSE'] },
    'node_modules/bare': { version: '1.0.0', license: 'MIT', files: ['README.md'] },
    'node_modules/vite': { version: '8.0.0', license: 'MIT', dev: true, files: ['LICENSE'] },
  };
const SHIPPED = Object.keys(PACKAGES).slice(0, 6);

/** Writes a repository with these packages. */
function writeRepository(): void {
  write('LICENSE', 'Our own terms.\r\nTheir end.\r\n');
  const packages = Object.entries(PACKAGES).map(([key, { files, ...entry }]) => {
    write(`${key}/package.json`, JSON.stringify({ version: entry.version }));
    for (const file of files)
      write(`${key}/${file}`, `${file} of ${key} ${entry.version}\r\nIts end.\r\n`);
    return [key, entry];
  });
  write('package-lock.json', JSON.stringify({ packages: Object.fromEntries(packages) }));
}
/** The modules of the app, as its two builds write them down, and those of the Worker. */
function writeModules(): void {
  const list = (name: string, keys: string[]): void =>
    write(
      `apps/web/.svelte-kit/output/client/.vite/modules-${name}.json`,
      JSON.stringify(keys.map((key) => join(root, key, 'index.js'))),
    );
  list('client', ['node_modules/svelte', 'node_modules/dexie', FONT]);
  list('serviceWorker', ['node_modules/tslib']);
}
const WORKER = ['node_modules/valibot/a.js', 'node_modules/tsyringe/node_modules/tslib/tslib.js'];
/** Writes licenses.txt of a build. */
async function writeAll(): Promise<string> {
  writeRepository();
  writeModules();
  const folder = join(root, 'apps', 'web', 'build');
  mkdirSync(folder, { recursive: true });
  await writeLicenses(root, 'production', folder, () => Promise.resolve(WORKER));
  return folder;
}

describe('the packages of a build', () => {
  it('reads them from the paths of its modules, each once, also one inside another', () => {
    expect(
      packagesOf(
        [
          join(root, 'node_modules', 'svelte', 'src', 'a.js'),
          `${root.replaceAll('\\', '/')}/node_modules/svelte/src/b.js?raw`,
          'node_modules/@scope/name/dist/index.mjs',
          'node_modules/tsyringe/node_modules/tslib/tslib.js',
          'apps/web/node_modules/one/index.js',
          `\0${join(root, 'node_modules', 'wrapped', 'a.js')}?commonjs`,
          // A work folder can share the packages of another one.
          '/elsewhere/node_modules/two/index.js',
        ],
        root,
      ),
    ).toEqual([
      'apps/web/node_modules/one',
      'node_modules/@scope/name',
      'node_modules/svelte',
      'node_modules/tsyringe/node_modules/tslib',
      'node_modules/two',
      'node_modules/wrapped',
    ]);
  });

  it('leaves out our own code and what our own plugins make up', () => {
    const ids = [
      'packages/engine/src/a.ts',
      join(root, 'apps/web/src/a.ts'),
      '\0virtual:catalog/en',
    ];
    expect(packagesOf(ids, root)).toEqual([]);
  });

  it('counts the code that a tool of the build adds by itself, under the name of the tool', () => {
    const ids = ['\0vite/preload-helper.js', '\0rolldown/runtime.js', '\0@scope/tool/a.js'];
    expect(packagesOf(ids, root)).toEqual([
      'node_modules/@scope/tool',
      'node_modules/rolldown',
      'node_modules/vite',
    ]);
  });

  it('gets them from Vite, those of files such as fonts too, and never from the server build', async () => {
    write('index.html', '<script type="module" src="/a.js"></script>');
    write('a.js', `import { a } from 'one'; import './a.css'; console.log(a);`);
    write('a.css', '@font-face { font-family: a; src: url(./node_modules/two/a.woff2); }');
    write('node_modules/one/package.json', '{ "name": "one", "type": "module", "main": "i.js" }');
    write('node_modules/one/i.js', 'export const a = Math.random();');
    write('node_modules/two/a.woff2', 'a font');
    const run = (how: BuildOptions): Promise<unknown> =>
      build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [modulesPlugin()],
        build: how,
      });
    // Without this Vite adds a script of its own for old browsers.
    const modulePreload = { polyfill: false };
    await run({ assetsInlineLimit: 0, modulePreload });
    const list = join(root, 'dist', '.vite', 'modules-client.json');
    const ids = JSON.parse(readFileSync(list, 'utf8')) as string[];
    expect(packagesOf(ids, root)).toEqual(['node_modules/one', 'node_modules/two']);
    // Vite adds a helper for a script that is loaded later, and only then ships code of its own.
    write('b.js', 'export const b = Math.random();');
    write('a.js', `import './a.css'; import('./b.js').then(({ b }) => console.log(b));`);
    await run({ assetsInlineLimit: 0, modulePreload });
    const more = JSON.parse(readFileSync(list, 'utf8')) as string[];
    expect(packagesOf(more, root)).toContain('node_modules/vite');
    await run({ ssr: 'a.js', outDir: 'server' });
    expect(existsSync(join(root, 'server', '.vite'))).toBe(false);
  });

  it('gets them from wrangler for the Worker, and finds a text for each', async () => {
    const keys = packagesOf(await workerModules('test'), ownRoot());
    expect(keys).toEqual(
      expect.arrayContaining([
        'node_modules/hono',
        'node_modules/jose',
        'node_modules/tsyringe/node_modules/tslib',
        'node_modules/valibot',
      ]),
    );
    expect(keys).not.toContain('node_modules/wrangler');
    expect(licensesText(ownRoot(), keys)).toMatch(/^hono \d+\.\d+\.\d+ \(MIT\)$/m);
  });
});

describe('licenses.txt', () => {
  it('has our own text first, then the packages, the font and the note on the name', () => {
    writeRepository();
    const text = licensesText(root, SHIPPED);
    const order = [
      'Our own terms.',
      'dexie 4.0.0 (Apache-2.0)',
      'svelte 5.0.0 (MIT)',
      'tslib 1.0.0 (0BSD)',
      'tslib 2.0.0 (0BSD)',
      'valibot 1.0.0 (MIT)',
      '@fontsource-variable/a-font 3.0.0 (OFL-1.1)',
      'The name Pitchkin and its icon are not covered',
    ].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(text).not.toContain('\r');
  });

  it('shows the license and the notice of a package, each in full', () => {
    writeRepository();
    const text = licensesText(root, SHIPPED);
    expect(text).toContain('LICENSE of node_modules/dexie 4.0.0');
    expect(text).toContain('NOTICE of node_modules/dexie 4.0.0');
    expect(text).toContain('CopyrightNotice.txt of node_modules/tsyringe/node_modules/tslib 1.0.0');
    expect(text).not.toContain('README');
  });

  it.each([
    'THIRD-PARTY-LICENSE',
    'ThirdPartyNoticeText.txt',
    'third_party.md',
    'LICENCE-MIT',
    'NOTICES',
    'a-license.html',
    'Copying.lesser',
  ])('shows %s of a package too', (file) => {
    writeRepository();
    write(`node_modules/svelte/${file}`, 'Terms of what it holds.');
    const text = licensesText(root, SHIPPED);
    expect(text).toContain('LICENSE.md of node_modules/svelte');
    expect(text).toContain('Terms of what it holds.');
  });

  it('shows the license of a package before its notices', () => {
    writeRepository();
    const text = licensesText(root, SHIPPED);
    const place = 'of node_modules/tsyringe/node_modules/tslib 1.0.0';
    expect(text.indexOf(`LICENSE.txt ${place}`)).toBeLessThan(
      text.indexOf(`CopyrightNotice.txt ${place}`),
    );
  });

  it.each(['js', 'cjs', 'mjs', 'ts', 'cts', 'mts', 'json', 'map', 'JS'])(
    'takes no file of code for a license text: .%s',
    (ending) => {
      writeRepository();
      write(`node_modules/bare/check-licenses.${ending}`, 'Some code.');
      expect(() => licensesText(root, ['node_modules/bare'])).toThrow(
        'bare 1.0.0 ships without a license text',
      );
    },
  );

  it('shows a text once that a package has under two names', () => {
    writeRepository();
    write('node_modules/svelte/COPYING', 'The same.\r\nEnd.\n');
    write('node_modules/svelte/LICENSE.md', 'The same.\nEnd.');
    expect(licensesText(root, SHIPPED).split('The same.')).toHaveLength(2);
  });

  it('takes COPYING for a license, but not the terms of what a package holds of others', () => {
    writeRepository();
    write('node_modules/bare/THIRD-PARTY-LICENSE', 'Terms of others.');
    expect(() => licensesText(root, ['node_modules/bare'])).toThrow(
      'bare 1.0.0 ships without a license text',
    );
    write('node_modules/bare/COPYING', 'Its terms.');
    expect(licensesText(root, ['node_modules/bare'])).toContain('Its terms.');
  });

  it('names a package that is installed under another name by its own', () => {
    writeRepository();
    const packages = { 'node_modules/alias': { name: 'real', version: '1.0.0', license: 'MIT' } };
    write('package-lock.json', JSON.stringify({ packages }));
    write('node_modules/alias/package.json', '{ "version": "1.0.0" }');
    write('node_modules/alias/LICENSE', 'Its terms.');
    const text = licensesText(root, ['node_modules/alias']);
    expect(text).toContain('real 1.0.0 (MIT)');
    expect(text).not.toContain('alias');
  });

  it('fails when another version is installed than the lockfile has', () => {
    writeRepository();
    write('node_modules/svelte/package.json', '{ "version": "4.9.0" }');
    expect(() => licensesText(root, SHIPPED)).toThrow(
      'svelte is 5.0.0 in package-lock.json and 4.9.0 in node_modules; run npm ci',
    );
  });

  it('fails for a package without a license text, or with an empty one, and names every one', () => {
    writeRepository();
    const keys = [...SHIPPED, 'node_modules/bare'];
    expect(() => licensesText(root, keys)).toThrow('bare 1.0.0 ships without a license text');
    write('node_modules/valibot/license', ' \n');
    expect(() => licensesText(root, keys)).toThrow(/valibot 1\.0\.0 .*\nbare 1\.0\.0 /);
    // A notice alone does not say what others may do.
    rmSync(join(root, 'node_modules/dexie/LICENSE'));
    expect(() => licensesText(root, SHIPPED)).toThrow('dexie 4.0.0 ships without a license text');
  });

  it('fails for a package that is a tool of development, or that the lockfile does not know', () => {
    writeRepository();
    expect(() => licensesText(root, ['node_modules/vite'])).toThrow(
      'vite 8.0.0 ships, but the lockfile has it as a tool of development',
    );
    expect(() => licensesText(root, ['node_modules/new'])).toThrow(
      'node_modules/new ships, but it is not in package-lock.json',
    );
  });
});

describe('the check of licenses.txt', () => {
  it('passes what the build wrote, from the page, the service worker and the Worker', async () => {
    const folder = await writeAll();
    expect(licensesProblems(folder, root)).toEqual([]);
    const text = readFileSync(join(folder, 'licenses.txt'), 'utf8');
    for (const name of ['svelte 5', 'tslib 2', 'valibot 1', 'tslib 1', '@fontsource-variable/a'])
      expect(text).toContain(`\n${name}`);
  });

  it('asks for the Worker of the environment that the build is for', async () => {
    const folder = await writeAll();
    const asked: string[] = [];
    const ofWorker = (environment: string): Promise<string[]> => {
      asked.push(environment);
      return Promise.resolve([]);
    };
    for (const flavor of ['production', 'staging', 'e2e'] as const)
      await writeLicenses(root, flavor, folder, ofWorker);
    expect(asked).toEqual(['', 'staging', 'e2e']);
  });

  it('finds a package that is gone, one without its text, and any other change', async () => {
    const folder = await writeAll();
    const file = join(folder, 'licenses.txt');
    const text = readFileSync(file, 'utf8');
    const start = text.indexOf('valibot 1.0.0');
    writeFileSync(file, text.slice(0, start) + text.slice(text.indexOf('@fontsource', start)));
    expect(licensesProblems(folder, root)).toEqual([
      'licenses.txt: lacks valibot 1.0.0 or a part of its texts',
    ]);
    writeFileSync(file, text.replace('NOTICE of node_modules/dexie 4.0.0', ''));
    expect(licensesProblems(folder, root)).toEqual([
      'licenses.txt: lacks dexie 4.0.0 or a part of its texts',
    ]);
    writeFileSync(file, text.replace('Our own terms.', 'No terms.'));
    expect(licensesProblems(folder, root)).toEqual([
      'licenses.txt: is not what the build wrote; build again',
    ]);
  });

  it('says which package has lost its license since the build', async () => {
    const folder = await writeAll();
    rmSync(join(root, 'node_modules/svelte/LICENSE.md'));
    expect(licensesProblems(folder, root)).toEqual([
      'licenses.txt: svelte 5.0.0 ships without a license text',
    ]);
  });

  it('fails without the file or without the list of what ships', async () => {
    const folder = await writeAll();
    rmSync(join(folder, 'licenses.txt'));
    expect(licensesProblems(folder, root)).toEqual(['licenses.txt: is missing; build again']);
    writeFileSync(join(folder, 'licenses.txt'), '');
    rmSync(join(root, 'apps/web/.svelte-kit/shipped'), { recursive: true });
    expect(licensesProblems(folder, root)).toEqual([
      'licenses.txt: nothing says which packages are in this build; check a build in the clone that made it',
    ]);
  });

  it('fails when a package is not found that every build holds, or a tool of the build is', async () => {
    const folder = await writeAll();
    const list = join(root, 'apps/web/.svelte-kit/shipped/build.json');
    const keys = JSON.parse(readFileSync(list, 'utf8')) as string[];
    expect(keys).toEqual(SHIPPED.toSorted());
    const check = (changed: string[]): string[] => {
      writeFileSync(list, JSON.stringify(changed));
      writeFileSync(join(folder, 'licenses.txt'), licensesText(root, changed));
      return licensesProblems(folder, root);
    };
    for (const name of ['svelte', 'dexie', 'valibot'])
      expect(check(keys.filter((key) => key !== `node_modules/${name}`))).toEqual([
        `licenses.txt: does not name ${name}, which every build holds`,
      ]);
    expect(check(keys.filter((key) => key !== FONT))).toEqual([
      'licenses.txt: does not name a font, which every build holds',
    ]);
    for (const name of ['lightningcss']) {
      const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
        packages: Record<string, object>;
      };
      lock.packages[`node_modules/${name}`] = { version: '1.0.0', license: 'MPL-2.0' };
      write('package-lock.json', JSON.stringify(lock));
      write(`node_modules/${name}/LICENSE`, 'its terms');
      write(`node_modules/${name}/package.json`, '{ "version": "1.0.0" }');
      expect(check([...keys, `node_modules/${name}`])).toEqual([
        `licenses.txt: names ${name}, which only builds the app`,
      ]);
    }
  });
});
