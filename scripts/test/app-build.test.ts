import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Flavor } from '../../apps/web/config/flavor.ts';
import { compileTime, flavorFrom } from '../../apps/web/config/flavor.ts';
import { appBuild, floorTexts, readFlavor, USAGE } from '../app-build.mjs';

/** Settings of an environment, as wrangler.jsonc names them. */
const vars = (environment: string, origin: string, key: string) => ({
  vars: { ENVIRONMENT: environment, APP_ORIGIN: origin, FIREBASE_API_KEY: key },
});
/** A wrangler.jsonc with comments and trailing commas, as the real one has them. */
const sample = (productionKey: string): string => `{
  // Production is the top level.
  "name": "app",
  "vars": ${JSON.stringify(vars('prod', 'https://app.example.com', productionKey).vars)},
  "env": {
    "staging": ${JSON.stringify(vars('staging', 'https://staging.example.com', ''))},
    "dev": ${JSON.stringify(vars('dev', 'http://localhost:5173', ''))},
    "e2e": ${JSON.stringify(vars('dev', 'http://localhost:5173', ''))},
  },
}
`;
/** Stands in for Vite: it writes down how it was started, and one file of a build. */
const FAKE_VITE = `
const fs = require('node:fs');
const flavor = JSON.parse(process.env.PK_FLAVOR);
fs.mkdirSync(flavor.outDir, { recursive: true });
fs.writeFileSync(flavor.outDir + '/floor.js', fs.readFileSync('floor.js'));
fs.writeFileSync(flavor.outDir + '/service-worker.js', flavor.buildId === 'unmarked' ? '' : 'self.a = "pk-stamp";');
fs.writeFileSync('started.json', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), flavor, node: process.env.NODE_ENV, vitest: process.env.VITEST ?? null }));
if (flavor.buildId === 'broken') process.exit(3);
`;

const FLOOR = readFileSync('apps/web/static/floor.js', 'utf8');
/** Writes the texts of the page for old phones into the catalog. */
function writeMessages(title: string): void {
  const folder = join(root, 'apps', 'web', 'src', 'lib', 'i18n', 'messages');
  mkdirSync(folder, { recursive: true });
  const entry = (message: string) => ({ message, note: 'The page for old phones.' });
  writeFileSync(
    join(folder, 'en.json'),
    JSON.stringify({
      'floor.blocked.body': entry('It is locked.'),
      'floor.blocked.title': entry('Unlock it'),
      'floor.body': entry('It is old.'),
      'floor.title': entry(title),
    }),
  );
}

let base = '';
let root = '';
let lines: string[] = [];
const print = (line: string): void => void lines.push(line);
/** The build of the stand-in for Vite is no real one, so the check of it is left out. */
const check = (): string[] => [];
/** Nor does it know what is in the app: this writes down what it was called with. */
const licenses = (from: string, flavor: string, folder: string): Promise<void> => {
  lines.push(`licenses of ${flavor}`);
  expect([from, folder]).toEqual([
    root,
    join(root, 'apps', 'web', flavor === 'e2e' ? 'build-e2e' : 'build'),
  ]);
  expect(readFileSync(join(folder, 'service-worker.js'), 'utf8')).not.toContain('/floor.js:');
  return Promise.resolve();
};
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'pitchkin app '));
  root = join(base, 'with space');
  lines = [];
  mkdirSync(join(root, 'apps', 'web'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'vite', 'bin'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{ "version": "1.2.3" }');
  writeFileSync(join(root, 'apps', 'web', 'floor.js'), FLOOR);
  writeMessages('Update it');
  writeFileSync(join(root, 'wrangler.jsonc'), sample('a-key'));
  writeFileSync(join(root, 'node_modules', 'vite', 'package.json'), '{ "name": "vite" }');
  writeFileSync(join(root, 'node_modules', 'vite', 'bin', 'vite.js'), FAKE_VITE);
  vi.stubEnv('BUILD_SHA', 'abc1234');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const GOOGLE = {
  identity: 'https://identitytoolkit.googleapis.com/v1',
  token: 'https://securetoken.googleapis.com/v1',
};
const EMULATOR = {
  identity: 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1',
  token: 'http://127.0.0.1:9099/securetoken.googleapis.com/v1',
};

describe('the build flavors', () => {
  it.each<[string, Omit<Flavor, 'name' | 'buildId' | 'killSwitch'>]>([
    [
      'production',
      {
        outDir: 'build',
        pseudo: false,
        diagnostics: false,
        config: {
          env: 'prod',
          version: '1.2.3',
          build: 'abc1234',
          origin: 'https://app.example.com',
          firebase: { key: 'a-key', ...GOOGLE },
        },
      },
    ],
    [
      'staging',
      {
        outDir: 'build',
        pseudo: true,
        diagnostics: true,
        config: {
          env: 'staging',
          version: '1.2.3',
          build: 'abc1234',
          origin: 'https://staging.example.com',
          firebase: { key: '', ...GOOGLE },
        },
      },
    ],
    [
      'e2e',
      {
        outDir: 'build-e2e',
        pseudo: true,
        diagnostics: true,
        config: {
          env: 'dev',
          version: '1.2.3',
          build: 'abc1234',
          origin: 'http://localhost:5173',
          firebase: { key: 'demo', ...EMULATOR },
        },
      },
    ],
  ])('reads %s from wrangler.jsonc', (name, expected) => {
    expect(readFlavor(root, { env: name })).toEqual({
      name,
      buildId: '1.2.3-abc1234',
      killSwitch: false,
      ...expected,
    });
  });

  it('takes the build id and the kill switch from the command', () => {
    expect(readFlavor(root, { env: 'e2e', buildId: 'a.b-1', killSwitch: true })).toMatchObject({
      buildId: 'a.b-1',
      killSwitch: true,
    });
  });

  it('asks git for the build when BUILD_SHA is not set', () => {
    vi.stubEnv('BUILD_SHA', '');
    const git = (...args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    git('init', '-q');
    git(
      '-c',
      'user.name=x',
      '-c',
      'user.email=x@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'x',
    );
    const head = git('rev-parse', 'HEAD').stdout.slice(0, 7);
    expect(head).toMatch(/^[0-9a-f]{7}$/);
    expect(readFlavor(root, { env: 'production' }).config.build).toBe(head);
  });

  it('hands the flavor to Vite, and gives the dev flavor without one', () => {
    const flavor = readFlavor(root, { env: 'production' });
    expect(flavorFrom({ PK_FLAVOR: JSON.stringify(flavor) })).toEqual(flavor);
    const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
      .version;
    for (const env of [{}, { PK_FLAVOR: '' }])
      expect(flavorFrom(env)).toEqual({
        name: 'dev',
        // Never the folder of a production build: Vite run by hand must not fill it.
        outDir: 'build-e2e',
        buildId: `${version}-dev`,
        killSwitch: false,
        pseudo: true,
        diagnostics: true,
        config: {
          env: 'dev',
          version,
          build: 'dev',
          origin: 'http://localhost:5173',
          firebase: { key: 'demo', ...EMULATOR },
        },
      });
  });

  it('keeps the dev flavor, which reads no file, equal to the dev environment', () => {
    const { config } = flavorFrom({});
    expect(readFlavor('.', { env: 'dev' }).config).toEqual({ ...config, build: 'abc1234' });
  });

  it('gives the code five compile-time constants', () => {
    const flavor = readFlavor(root, { env: 'production' });
    expect(compileTime(flavor)).toEqual({
      __PK_CONFIG__: JSON.stringify(flavor.config),
      __PK_PSEUDO__: 'false',
      __PK_DIAG__: 'false',
      __PK_BUILD_ID__: '"1.2.3-abc1234"',
      __PK_FLAVOR__: JSON.stringify(JSON.stringify(flavor)),
    });
  });
});

describe('app-build', () => {
  it('empties the folder and starts Vite itself, also from a path with a space', async () => {
    const out = join(root, 'apps', 'web', 'build');
    mkdirSync(out);
    writeFileSync(join(out, 'old.txt'), 'old');
    expect(
      await appBuild(['--env', 'production'], { root, print, warn: print, check, licenses }),
    ).toBe(0);
    expect(() => readFileSync(join(out, 'old.txt'))).toThrow();
    const started = JSON.parse(
      readFileSync(join(root, 'apps', 'web', 'started.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(started).toMatchObject({
      args: ['build'],
      flavor: { name: 'production', buildId: '1.2.3-abc1234' },
      node: 'production',
      vitest: null,
    });
    expect(String(started['cwd'])).toContain('with space');
    expect(lines).toEqual(['licenses of production', 'build: production 1.2.3-abc1234 ok']);
  });

  it('refuses an unknown environment, option or build id with how to use it', async () => {
    for (const args of [
      ['--env', 'live'],
      ['--env', 'dev'],
      ['--env'],
      [],
      ['--env', 'e2e', '--fast'],
      ['--env', 'e2e', 'more'],
      ['--env', 'e2e', '--build-id', 'a b'],
      ['--env', 'e2e', '--build-id', ''],
      ['--env', 'e2e', '--build-id', 'x'.repeat(41)],
    ]) {
      lines = [];
      expect(
        await appBuild(args, { root, print, warn: print, check, licenses }),
        args.join(' '),
      ).toBe(1);
      expect(lines.at(-1), args.join(' ')).toBe(USAGE);
    }
    expect(() => readFileSync(join(root, 'apps', 'web', 'started.json'))).toThrow();
  });

  it('refuses a BUILD_SHA that is no build id', async () => {
    vi.stubEnv('BUILD_SHA', 'a b');
    expect(await appBuild(['--env', 'e2e'], { root, print, warn: print, check, licenses })).toBe(1);
    expect(lines.join('\n')).toContain('BUILD_SHA');
  });

  it('warns about an empty Firebase key, and stops when the key is required', async () => {
    const warning = 'warning: no Firebase key for staging; email sign-in will be off';
    expect(
      await appBuild(['--env', 'staging'], { root, print, warn: print, check, licenses }),
    ).toBe(0);
    // Vite's output in between pushes the first one out of sight.
    expect(lines).toEqual([
      warning,
      'licenses of staging',
      'build: staging 1.2.3-abc1234 ok',
      warning,
    ]);
    lines = [];
    rmSync(join(root, 'apps', 'web', 'started.json'));
    expect(
      await appBuild(['--env', 'staging', '--require-config'], {
        root,
        print,
        warn: print,
        check,
        licenses,
      }),
    ).toBe(1);
    expect(lines).toEqual([warning]);
    expect(() => readFileSync(join(root, 'apps', 'web', 'started.json'))).toThrow();
    expect(
      await appBuild(['--env', 'production', '--require-config'], {
        root,
        print,
        warn: print,
        check,
        licenses,
      }),
    ).toBe(0);
  });

  it('ends with a word about the kill switch, which nobody should build by accident', async () => {
    const run = (...more: string[]) =>
      appBuild(['--env', 'staging', ...more], { root, print, warn: print, check, licenses });
    expect(await run('--kill-switch')).toBe(0);
    expect(lines.at(-1)).toBe(
      'warning: this build has the kill switch: its worker takes the offline app off every phone that opens it',
    );
    lines = [];
    expect(await run()).toBe(0);
    expect(lines.join('\n')).not.toContain('kill switch');
  });

  it('fails when Vite fails', async () => {
    expect(
      await appBuild(['--env', 'e2e', '--build-id', 'broken'], {
        root,
        print,
        warn: print,
        check,
        licenses,
      }),
    ).toBe(1);
    expect(lines.at(-1)).toBe('build: Vite failed with exit code 3');
  });

  it('writes the hashes of the finished files into the worker, but not into a kill switch', async () => {
    const folder = join(root, 'apps', 'web', 'build');
    const worker = (): string => readFileSync(join(folder, 'service-worker.js'), 'utf8');
    const build = (...more: string[]): Promise<number> =>
      appBuild(['--env', 'production', ...more], { root, print, warn: print, check, licenses });
    expect(await build()).toBe(0);
    const floor = createHash('sha256').update(readFileSync(join(folder, 'floor.js')));
    expect(worker()).toBe(`self.a = "/floor.js:${floor.digest('hex')}";`);
    expect(await build('--kill-switch')).toBe(0);
    expect(worker()).toBe('self.a = "pk-stamp";');
    expect(await build('--build-id', 'unmarked')).toBe(1);
    expect(lines).toContain('build: service-worker.js has no one place for the hashes');
  });

  it('writes the texts of the catalog into floor.js, with the test language where a build has it', async () => {
    const texts = (outDir: string) =>
      floorTexts(readFileSync(join(root, 'apps', 'web', outDir, 'floor.js'), 'utf8'));
    expect(
      await appBuild(['--env', 'production'], { root, print, warn: print, check, licenses }),
    ).toBe(0);
    const en = ['Update it', 'It is old.', 'Unlock it', 'It is locked.'];
    expect(texts('build')).toEqual({ en });
    expect(await appBuild(['--env', 'e2e'], { root, print, warn: print, check, licenses })).toBe(0);
    expect(texts('build-e2e')).toEqual({
      en,
      'en-XA': en.map((): unknown => expect.stringMatching(/^\[.+\]$/)),
    });
  });

  it('stops before Vite when a text cannot be read', async () => {
    writeMessages('Update {it');
    expect(await appBuild(['--env', 'e2e'], { root, print, warn: print, check, licenses })).toBe(1);
    expect(lines.join('\n')).toContain('floor.title');
    expect(() => readFileSync(join(root, 'apps', 'web', 'started.json'))).toThrow();
  });

  it('fails when the build is not as it must be', async () => {
    const bad = (folder: string, name: string): string[] => [`${name} in ${folder}`];
    expect(
      await appBuild(['--env', 'e2e'], { root, print, warn: print, check: bad, licenses }),
    ).toBe(1);
    expect(lines).toEqual([
      'licenses of e2e',
      `check-build: e2e in ${join(root, 'apps', 'web', 'build-e2e')}`,
    ]);
  });

  it('fails when a package has no license text', async () => {
    const bad = (): Promise<void> =>
      Promise.reject(new Error('a 1.0.0 ships without a license text'));
    const parts = { root, print, warn: print, check, licenses: bad };
    expect(await appBuild(['--env', 'production'], parts)).toBe(1);
    expect(lines).toEqual(['build: a 1.0.0 ships without a license text']);
  });

  it('ends the command with exit code 1 and the usage line', () => {
    const run = spawnSync(process.execPath, ['scripts/app-build.mjs', '--env', 'live'], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(1);
    expect(run.stderr.trim()).toBe(USAGE);
  });
});
