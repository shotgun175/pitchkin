import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const PLAYWRIGHT = pathToFileURL(require.resolve('@playwright/test/package.json'));
const CLI = require.resolve('@playwright/test/cli');
const REPORTER = resolve('e2e/retry-reporter.ts');

let folder = '';
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin-retries-'));
  const library = JSON.stringify(new URL('index.mjs', PLAYWRIGHT).href);
  writeFileSync(
    join(folder, 'config.mjs'),
    `export default {
      testDir: '.', outputDir: './results', retries: 1, workers: 1,
      reporter: [[${JSON.stringify(REPORTER)}]],
      projects: [
        { name: 'phone', testIgnore: /late/ },
        { name: 'desk', testIgnore: /late/, grep: /good/ },
        { name: 'late', testMatch: /late/ },
      ],
    };`,
  );
  writeFileSync(
    join(folder, 'some.spec.mjs'),
    `import { expect, test } from ${library};
    test('good', () => {});
    test.describe('a screen', () => {
      test('shaky', ({}, { retry }) => expect(retry).toBe(1));
      test('bad', () => expect(1).toBe(2));
    });
    test('meant to fail', () => { test.fail(); expect(1).toBe(2); });
    test('left out', () => { test.skip(); });`,
  );
  writeFileSync(
    join(folder, 'late.spec.mjs'),
    `import { test } from ${library};
    import { refuseLeftovers } from ${JSON.stringify(pathToFileURL(resolve('e2e/offsite-proxy.ts')).href)};
    test('late', ({}, { retry }) => refuseLeftovers(retry ? [] : ['example.com:443'], 'before this test began'));
    test('late, and meant to fail', () => { test.fail(); refuseLeftovers(['example.com:81'], 'too late'); });`,
  );
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Runs Playwright on the tests above, which need no browser. */
function run(summary: string | undefined, args: readonly string[] = []): SpawnSyncReturns<string> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined) env['GITHUB_STEP_SUMMARY'] = summary;
  return spawnSync(process.execPath, [CLI, 'test', '-c', join(folder, 'config.mjs'), ...args], {
    encoding: 'utf8',
    env,
  });
}

describe('the list of retried tests in the summary of a job', () => {
  it('has a line for the shaky test and the bad one, and says when there is none', () => {
    const summary = join(folder, 'summary.md');
    writeFileSync(summary, 'what was there before\n');
    const { status, stderr } = run(summary, ['--project=phone', '--project=desk']);
    expect(stderr).toBe('');
    expect(status).toBe(1);
    expect(readFileSync(summary, 'utf8')).toBe(
      [
        'what was there before',
        '## Retried tests in phone',
        '',
        '- some.spec.mjs: a screen > shaky (2 attempts, passed)',
        '- some.spec.mjs: a screen > bad (2 attempts, failed)',
        '',
        '## Retried tests in desk',
        '',
        'No test was retried.',
        '',
        '',
      ].join('\n'),
    );
  });

  it('counts as failed what a run without tolerance for shaky tests counts as failed', () => {
    const shaky = ['--project=phone', '--grep=shaky'];
    const summary = join(folder, 'strict.md');
    expect(run(summary, shaky).status).toBe(0);
    // The nightly run ends red for the same test, which passed at its second attempt all the same.
    expect(run(summary, [...shaky, '--fail-on-flaky-tests']).status).toBe(1);
    const line = '- some.spec.mjs: a screen > shaky (2 attempts, passed)';
    expect(
      readFileSync(summary, 'utf8')
        .split('\n')
        .filter((each) => each === line),
    ).toHaveLength(2);
  });

  it('does nothing outside of a job', () => {
    const { status, stdout, stderr } = run(undefined, ['--project=desk']);
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it('ends a run as failed when a request came after its test, whatever a second attempt says', () => {
    for (const [name, host] of [
      ['late$', 'before this test began: example.com:443'],
      ['meant to fail', 'too late: example.com:81'],
    ] as const) {
      const { status, stderr } = run(undefined, ['--project=late', `--grep=${name}`]);
      expect(status, name).toBe(1);
      expect(stderr, name).toBe(
        'The run fails: a request to another machine came after its test was over.\n' +
          `  OffsiteLeftover: asked for ${host}\n`,
      );
    }
  });
});
