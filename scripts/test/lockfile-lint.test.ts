import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  lockfileProblems,
  packageName,
  type LockEntry,
  type Lockfile,
} from '../lockfile-lint.mjs';

const lock = (packages: Record<string, LockEntry>): Lockfile => ({ lockfileVersion: 3, packages });
const fromRegistry = (name: string, version: string): LockEntry => ({
  version,
  resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
  integrity: 'sha512-AAAA',
});

describe('lockfileProblems', () => {
  it('accepts registry packages, workspace entries, workspace links and bundled packages', () => {
    expect(
      lockfileProblems(
        'package-lock.json',
        lock({
          '': { name: 'pitchkin', version: '0.0.0' },
          'packages/engine': { name: '@pitchkin/engine', version: '0.0.0' },
          'node_modules/@pitchkin/engine': { resolved: 'packages/engine', link: true },
          'node_modules/left': fromRegistry('left', '1.0.0'),
          'node_modules/left/node_modules/inner': { version: '2.0.0', inBundle: true },
        }),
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
        'node_modules/stray': { resolved: '../outside', link: true },
      }),
    );
    expect(problems).toHaveLength(5);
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
    expect(lockfileProblems('package-lock.json', real)).toEqual([]);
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
