import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_ARGS,
  auditNote,
  auditProblems,
  seriousAdvisories,
  type AuditReport,
} from '../audit-check.mjs';
import { makeTempRepo } from './helpers/temp-repo';

const report: AuditReport = {
  vulnerabilities: {
    left: {
      name: 'left',
      via: [
        {
          name: 'left',
          severity: 'high',
          title: 'Prototype pollution',
          url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
        },
        {
          name: 'left',
          severity: 'low',
          title: 'Minor',
          url: 'https://github.com/advisories/GHSA-low1-low2-low3',
        },
      ],
    },
    right: { name: 'right', via: ['left'] },
  },
};
const NOW = new Date('2026-10-16T12:00:00Z');

describe('seriousAdvisories', () => {
  it('keeps high and critical advisories once each', () => {
    expect(seriousAdvisories(report)).toEqual([
      { id: 'GHSA-aaaa-bbbb-cccc', name: 'left', severity: 'high', title: 'Prototype pollution' },
    ]);
    expect(seriousAdvisories({})).toEqual([]);
  });
});

describe('auditProblems (spec 11.11)', () => {
  it('fails an advisory that no live allowlist entry names', () => {
    expect(auditProblems(seriousAdvisories(report), [], NOW)).toEqual([
      'left: high advisory GHSA-aaaa-bbbb-cccc (Prototype pollution)',
    ]);
  });

  it('accepts an allowlisted advisory for 30 days, then fails the stale entry', () => {
    const fresh = [
      { id: 'GHSA-aaaa-bbbb-cccc', reason: 'no fix released yet', added: '2026-10-01' },
    ];
    const stale = [
      { id: 'GHSA-aaaa-bbbb-cccc', reason: 'no fix released yet', added: '2026-09-01' },
    ];
    expect(auditProblems(seriousAdvisories(report), fresh, NOW)).toEqual([]);
    expect(auditProblems(seriousAdvisories(report), stale, NOW)).toHaveLength(2);
  });
});

describe('the audit cannot be switched off or stretched', () => {
  it('forces the public registry and an online audit over any .npmrc', () => {
    expect(AUDIT_ARGS).toEqual(
      expect.arrayContaining(['--offline=false', '--registry=https://registry.npmjs.org/']),
    );
  });

  it('rejects an entry dated in the future, allowing one day for time zones', () => {
    const entry = (added: string) => [{ id: 'GHSA-aaaa-bbbb-cccc', reason: 'no fix yet', added }];
    expect(auditProblems(seriousAdvisories(report), entry('2026-10-17'), NOW)).toEqual([]);
    const problems = auditProblems(seriousAdvisories(report), entry('2026-10-18'), NOW);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/in the future/);
  });
});

describe('auditNote', () => {
  it('says so when nothing ships', () => {
    const nothing = {
      packages: {
        '': {},
        'packages/engine': {},
        'node_modules/@pitchkin/engine': { link: true },
        'node_modules/vitest': { dev: true },
      },
    };
    expect(auditNote(nothing)).toMatch(/nothing ships yet/);
    expect(auditNote({ packages: { 'node_modules/hono': {} } })).toBe('');
  });
});

describe('the command', () => {
  it('runs npm with the arguments that keep the audit online and on the public registry', () => {
    const repo = makeTempRepo();
    try {
      // Stands in for npm: records its arguments and reports nothing.
      repo.write(
        'fake-npm.mjs',
        "import { writeFileSync } from 'node:fs';\n" +
          "writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));\n" +
          "process.stdout.write('{}');\n",
      );
      repo.write('audit-allowlist.json', '{ "exceptions": [] }');
      repo.write('package-lock.json', '{ "packages": {} }');
      // Windows ignores the case of variable names, so drop every spelling before setting one.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'npm_execpath'),
      );
      env['npm_execpath'] = join(repo.root, 'fake-npm.mjs');
      const result = spawnSync(process.execPath, [resolve('scripts/audit-check.mjs')], {
        cwd: repo.root,
        encoding: 'utf8',
        env,
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(readFileSync(join(repo.root, 'args.json'), 'utf8'))).toEqual([
        'audit',
        '--omit=dev',
        '--json',
        '--offline=false',
        '--registry=https://registry.npmjs.org/',
      ]);
    } finally {
      repo.remove();
    }
  });
});
