import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  shrinkwrapProblems,
  lockfileProblems,
  packageName,
  type LockEntry,
  type Lockfile,
} from '../lockfile-lint.mjs';
import { makeTempRepo } from './helpers/temp-repo';

const lock = (packages: Record<string, LockEntry>): Lockfile => ({ lockfileVersion: 3, packages });
const fromRegistry = (name: string, version: string): LockEntry => ({
  version,
  resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
  integrity: 'sha512-AAAA',
});

describe('lockfileProblems', () => {
  it('accepts registry packages, workspace entries, and workspace links', () => {
    expect(
      lockfileProblems(
        'package-lock.json',
        lock({
          '': { name: 'pitchkin', version: '0.0.0' },
          'packages/engine': { name: '@pitchkin/engine', version: '0.0.0' },
          'node_modules/@pitchkin/engine': { resolved: 'packages/engine', link: true },
          'node_modules/left': fromRegistry('left', '1.0.0'),
        }),
        ['packages/*'],
      ),
    ).toEqual([]);
  });

  it('rejects git, tarball and plain http sources, missing hashes and stray links', () => {
    const problems = lockfileProblems(
      'package-lock.json',
      lock({
        'node_modules/from-git': {
          version: '1.0.0',
          resolved: 'git+ssh://git@github.com/someone/thing.git#abc',
        },
        'node_modules/from-tarball': {
          version: '1.0.0',
          resolved: 'https://example.com/thing.tgz',
          integrity: 'sha512-AAAA',
        },
        'node_modules/no-hash': {
          version: '1.0.0',
          resolved: 'https://registry.npmjs.org/no-hash/-/no-hash-1.0.0.tgz',
        },
        '../outside': { version: '1.0.0' },
        'node_modules/stray': { resolved: '../outside', link: true },
      }),
    );
    expect(problems).toHaveLength(6);
    expect(problems.join('\n')).toMatch(/from-git comes from git\+ssh/);
    expect(problems.join('\n')).toMatch(/stray links to \.\.\/outside/);
  });

  it('requires lockfileVersion 3', () => {
    expect(lockfileProblems('package-lock.json', { lockfileVersion: 2, packages: {} })).toEqual([
      'package-lock.json: lockfileVersion is 2; npm 9 or later writes 3',
    ]);
  });

  it('holds Svelte at or above 5.57.2 wherever it appears (spec 15.1)', () => {
    const problems = lockfileProblems(
      'package-lock.json',
      lock({
        'node_modules/svelte': fromRegistry('svelte', '5.57.1'),
        'node_modules/kit/node_modules/svelte': fromRegistry('svelte', '5.40.0'),
        'apps/web/node_modules/svelte': fromRegistry('svelte', '5.57.2'),
      }),
    );
    expect(problems).toEqual([
      'package-lock.json: svelte 5.57.1 is below the floor 5.57.2 (spec 15.1)',
      'package-lock.json: svelte 5.40.0 is below the floor 5.57.2 (spec 15.1)',
    ]);
  });

  it('passes the repository lockfile', () => {
    const real = JSON.parse(readFileSync('package-lock.json', 'utf8')) as Lockfile;
    expect(lockfileProblems('package-lock.json', real, ['packages/*', 'apps/*'])).toEqual([]);
  });
});

describe('helpers', () => {
  it('names packages from lockfile keys', () => {
    expect(packageName('node_modules/@scope/pkg')).toBe('@scope/pkg');
    expect(packageName('node_modules/a/node_modules/c')).toBe('c');
    expect(packageName('packages/engine')).toBe('');
  });

  it('compares versions numerically, with prereleases first', () => {
    expect(compareVersions('5.57.2', '5.57.2')).toBe(0);
    expect(compareVersions('5.57.10', '5.57.2')).toBeGreaterThan(0);
    expect(compareVersions('5.58.0-next.1', '5.58.0')).toBeLessThan(0);
    expect(compareVersions('6.0.0', '5.99.99')).toBeGreaterThan(0);
  });
});

describe('entries that would slip past the lint', () => {
  const forged: LockEntry = {
    version: '1.0.0',
    resolved: 'https://evil.example.com/left.tgz',
    license: 'GPL-3.0-only',
    inBundle: true,
  };

  it('rejects inBundle, which npm ignores when it installs', () => {
    const problems = lockfileProblems('package-lock.json', lock({ 'node_modules/left': forged }));
    expect(problems.join('\n')).toMatch(/left is marked inBundle/);
    expect(problems.join('\n')).toMatch(/comes from https:\/\/evil\.example\.com/);
    expect(problems.join('\n')).toMatch(/has no integrity hash/);
  });

  it('rejects npm-shrinkwrap.json at any depth, which npm prefers over package-lock.json', () => {
    expect(
      shrinkwrapProblems([
        'package-lock.json',
        'npm-shrinkwrap.json',
        'apps/web/npm-shrinkwrap.json',
      ]),
    ).toEqual([
      'npm-shrinkwrap.json: npm installs from it instead of package-lock.json; delete it',
      'apps/web/npm-shrinkwrap.json: npm installs from it instead of package-lock.json; delete it',
    ]);
  });

  it('accepts only workspaces that match the root package.json', () => {
    const problems = lockfileProblems(
      'package-lock.json',
      lock({
        'vendor/thing': { version: '1.0.0' },
        'node_modules/thing': { resolved: 'vendor/thing', link: true },
        'apps/..': { version: '1.0.0' },
      }),
      ['packages/*', 'apps/*'],
    );
    expect(problems).toEqual([
      'package-lock.json: vendor/thing is not a workspace in package.json',
      'package-lock.json: node_modules/thing links to vendor/thing, which is not a workspace of this repository',
      'package-lock.json: apps/.. is not a workspace in package.json',
    ]);
  });

  it('holds the Svelte floor against an alias', () => {
    expect(
      lockfileProblems(
        'package-lock.json',
        lock({ 'node_modules/ui': { ...fromRegistry('svelte', '5.40.0'), name: 'svelte' } }),
      ),
    ).toEqual(['package-lock.json: svelte 5.40.0 is below the floor 5.57.2 (spec 15.1)']);
  });
});

describe('the command', () => {
  it('reads the workspace globs from package.json and looks for a shrinkwrap file', () => {
    const repo = makeTempRepo();
    const run = () =>
      spawnSync(process.execPath, [resolve('scripts/lockfile-lint.mjs')], {
        cwd: repo.root,
        encoding: 'utf8',
      });
    try {
      repo.write('package.json', JSON.stringify({ workspaces: ['packages/*'] }));
      repo.write(
        'package-lock.json',
        JSON.stringify(
          lock({
            '': { name: 'pitchkin' },
            'packages/engine': { name: '@pitchkin/engine' },
            'node_modules/@pitchkin/engine': { resolved: 'packages/engine', link: true },
          }),
        ),
      );
      expect(run()).toMatchObject({ status: 0, stdout: 'lockfile-lint: ok\n' });
      repo.write('apps/web/npm-shrinkwrap.json', '{}');
      const failed = run();
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain('apps/web/npm-shrinkwrap.json: npm installs from it');
    } finally {
      repo.remove();
    }
  });
});
