import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEVELOPMENT_LICENSES,
  PRODUCTION_LICENSES,
  expressionAllowed,
  licenseProblems,
  type LicenseException,
} from '../license-check.mjs';
import type { LockEntry, Lockfile } from '../lockfile-lint.mjs';

const pkg = (version: string, license: unknown, dev = false): LockEntry => ({
  version,
  resolved: 'https://registry.npmjs.org/x/-/x.tgz',
  integrity: 'sha512-AAAA',
  license,
  dev,
});
const lockOf = (packages: Record<string, LockEntry>): Lockfile => ({
  lockfileVersion: 3,
  packages: { '': { name: 'pitchkin', version: '0.0.0', license: 'MIT' }, ...packages },
});

describe('expressionAllowed', () => {
  it('reads SPDX expressions: OR needs one side, AND needs both, WITH is never allowed', () => {
    expect(expressionAllowed('MIT', PRODUCTION_LICENSES)).toBe(true);
    expect(expressionAllowed('(MIT OR GPL-3.0-only)', PRODUCTION_LICENSES)).toBe(true);
    expect(expressionAllowed('MIT AND GPL-3.0-only', PRODUCTION_LICENSES)).toBe(false);
    expect(expressionAllowed('(MIT OR (Apache-2.0 AND BSD-3-Clause))', PRODUCTION_LICENSES)).toBe(
      true,
    );
    expect(expressionAllowed('Apache-2.0 WITH LLVM-exception', PRODUCTION_LICENSES)).toBe(false);
    expect(expressionAllowed('MPL-2.0', PRODUCTION_LICENSES)).toBe(false);
    expect(expressionAllowed('MPL-2.0', DEVELOPMENT_LICENSES)).toBe(true);
    expect(expressionAllowed('UNLICENSED', DEVELOPMENT_LICENSES)).toBe(false);
    expect(expressionAllowed('MIT OR', PRODUCTION_LICENSES)).toBe(false);
  });
});

describe('licenseProblems (spec 15.2)', () => {
  it('applies the production tier unless the lockfile marks a package dev', () => {
    const problems = licenseProblems(
      lockOf({
        'node_modules/hono': pkg('4.13.13', 'MIT'),
        'node_modules/axe-core': pkg('4.14.0', 'MPL-2.0', true),
        'node_modules/caniuse-lite': pkg('1.0.1', 'CC-BY-4.0', true),
        'node_modules/shipped-mpl': pkg('1.0.0', 'MPL-2.0'),
        'node_modules/no-license': pkg('1.0.0', undefined, true),
        'node_modules/closed': pkg('1.0.0', 'UNLICENSED', true),
        'node_modules/@fontsource/bricolage-grotesque': pkg('5.0.0', 'OFL-1.1'),
        'node_modules/not-a-font': pkg('1.0.0', 'OFL-1.1'),
        'node_modules/legacy': pkg('1.0.0', { type: 'MIT' }),
      }),
      { exceptions: [] },
    );
    expect(problems.map((problem) => problem.split(':')[0])).toEqual([
      'shipped-mpl@1.0.0',
      'no-license@1.0.0',
      'closed@1.0.0',
      'not-a-font@1.0.0',
    ]);
  });

  it('accepts a dated exception that names the package, version, license and tier', () => {
    const exception: LicenseException = {
      package: 'shipped-mpl',
      version: '1.0.0',
      license: 'MPL-2.0',
      tier: 'production',
      reason: 'example',
      added: '2026-10-16',
    };
    expect(
      licenseProblems(lockOf({ 'node_modules/shipped-mpl': pkg('1.0.0', 'MPL-2.0') }), {
        exceptions: [exception],
      }),
    ).toEqual([]);
    expect(
      licenseProblems(lockOf({ 'node_modules/shipped-mpl': pkg('1.0.1', 'MPL-2.0') }), {
        exceptions: [exception],
      }),
    ).toHaveLength(1);
  });

  it('rejects exceptions without a reason or a date', () => {
    const bad = {
      package: 'x',
      version: '1.0.0',
      license: 'MPL-2.0',
      tier: 'production',
      reason: '',
      added: 'soon',
    };
    expect(licenseProblems(lockOf({}), { exceptions: [bad as LicenseException] })).toHaveLength(1);
  });

  it("requires Pitchkin's own packages to be MIT", () => {
    const lock = lockOf({
      'packages/engine': { name: '@pitchkin/engine', version: '0.0.0', license: 'ISC' },
    });
    expect(licenseProblems(lock, { exceptions: [] })).toEqual([
      "packages/engine: Pitchkin's own packages are MIT (spec 13.1); found ISC",
    ]);
  });

  it('passes the repository lockfile with its exceptions file', () => {
    const real = JSON.parse(readFileSync('package-lock.json', 'utf8')) as Lockfile;
    const document = JSON.parse(readFileSync('license-exceptions.json', 'utf8')) as {
      exceptions: LicenseException[];
    };
    expect(licenseProblems(real, document)).toEqual([]);
  });
});

describe('bundled entries', () => {
  it('rejects inBundle and still reads the license', () => {
    const problems = licenseProblems(
      lockOf({ 'node_modules/left': { ...pkg('1.0.0', 'GPL-3.0-only'), inBundle: true } }),
      { exceptions: [] },
    );
    expect(problems).toHaveLength(2);
    // report() adds the check's name, so the message must not carry it too.
    expect(problems[0]).toMatch(/^node_modules\/left is marked inBundle/);
    expect(problems[1]).toMatch(/GPL-3\.0-only/);
  });
});

describe('aliased packages', () => {
  it("uses the entry's own name, not its install path", () => {
    const aliased = { ...pkg('1.0.0', 'OFL-1.1'), name: 'not-a-font' };
    expect(
      licenseProblems(lockOf({ 'node_modules/@fontsource/inter': aliased }), { exceptions: [] }),
    ).toEqual([expect.stringMatching(/^not-a-font@1\.0\.0: license OFL-1\.1/)]);
    const font = { ...pkg('5.0.0', 'OFL-1.1'), name: '@fontsource/inter' };
    expect(licenseProblems(lockOf({ 'node_modules/heading': font }), { exceptions: [] })).toEqual(
      [],
    );
  });
});
