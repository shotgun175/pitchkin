import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classify, runtimeMoved, versionBumpOnly } from '../changes.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

let repo: TempRepo | undefined;
afterEach(() => {
  repo?.remove();
  repo = undefined;
});

const lockWith = (versions: Record<string, string>): string =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: Object.fromEntries(
      Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version }]),
    ),
  });

describe('classify', () => {
  it('treats handbook pages and root Markdown as documentation only', () => {
    expect(classify(['handbook/getting-started.md', 'README.md'])).toEqual({
      docsOnly: true,
      compat: false,
      routes: [],
    });
    expect(classify(['apps/web/README.md']).docsOnly).toBe(false);
  });

  it('marks Worker, shared package and dependency changes for the compat run', () => {
    expect(classify(['packages/db/migrations/ledger/0002_add.sql']).compat).toBe(true);
    expect(classify(['apps/worker/src/app.ts']).compat).toBe(true);
    expect(classify(['package-lock.json']).compat).toBe(true);
    expect(classify(['.github/workflows/ci.yml'])).toEqual({
      docsOnly: false,
      compat: false,
      routes: [],
    });
  });

  it('lists touched route files for the e2e scope', () => {
    expect(classify(['apps/web/src/routes/g/+page.svelte', 'handbook/x.md']).routes).toEqual([
      'apps/web/src/routes/g/+page.svelte',
    ]);
  });

  it('lists what every screen is made of too', () => {
    const everywhere = [
      'apps/web/src/lib/ui/Row.svelte',
      'apps/web/src/lib/i18n/messages/en.ts',
      'apps/web/src/app.css',
      'apps/web/src/app.html',
      'apps/web/static/fonts/a.woff2',
      'e2e/sweep.ts',
    ];
    const elsewhere = ['apps/web/src/lib/sync/client.ts', 'apps/web/src/app.d.ts', 'package.json'];
    expect(classify([...everywhere, ...elsewhere]).routes).toEqual(everywhere);
  });

  it('treats an unknown diff, such as the first push to main, as everything changed (Review Focus 3)', () => {
    expect(classify([])).toEqual({ docsOnly: false, compat: true, routes: [] });
  });
});

describe('versionBumpOnly', () => {
  it('recognizes the patch bump of package.json and package-lock.json', () => {
    const before = JSON.stringify({ name: 'pitchkin', version: '0.0.1', private: true });
    const after = JSON.stringify({ name: 'pitchkin', version: '0.0.2', private: true });
    expect(versionBumpOnly(before, after)).toBe(true);
    expect(
      versionBumpOnly(
        before,
        JSON.stringify({ name: 'pitchkin', version: '0.0.2', private: false }),
      ),
    ).toBe(false);
    const lockBefore = JSON.stringify({ version: '0.0.1', packages: { '': { version: '0.0.1' } } });
    const lockAfter = JSON.stringify({ version: '0.0.2', packages: { '': { version: '0.0.2' } } });
    expect(versionBumpOnly(lockBefore, lockAfter)).toBe(true);
    expect(versionBumpOnly(null, after)).toBe(false);
  });
});

describe('runtimeMoved (spec 12.7, 18.6)', () => {
  it('names each worker-runtime package that moved and a new compatibility date', () => {
    const before = lockWith({ hono: '4.13.13', jose: '6.2.12' });
    const after = lockWith({ hono: '4.13.14', jose: '6.2.12', valibot: '1.5.0' });
    const wranglerBefore = '{ "compatibility_date": "2026-10-01" }';
    const wranglerAfter = '{ "compatibility_date": "2026-11-01" }';
    expect(runtimeMoved(before, after, wranglerBefore, wranglerAfter)).toEqual([
      'hono 4.13.13 -> 4.13.14',
      'valibot absent -> 1.5.0',
      'compatibility_date 2026-10-01 -> 2026-11-01',
    ]);
    expect(runtimeMoved(before, before, null, null)).toEqual([]);
  });
});

describe('the command line', () => {
  it('prints a lockfile version on one line, with nothing GitHub reads as a command', () => {
    repo = makeTempRepo();
    repo.write('package-lock.json', lockWith({ hono: '4.13.13' }));
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: base']);
    repo.run(['switch', '-q', '-c', 'feature']);
    repo.write('package-lock.json', lockWith({ hono: '4\n::stop-commands::x ##[error]y' }));
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'build: bump']);
    const lines = execFileSync(
      process.execPath,
      [resolve('scripts/changes.mjs'), '--base', 'main', '--head', 'feature'],
      { cwd: repo.root, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '' } },
    ).split('\n');
    expect(lines.filter((line) => line.startsWith('::'))).toEqual([
      expect.stringMatching(/^::notice title=.*4\.13\.13 -> 4 ::stop-commands::x # #\[error\]y/),
    ]);
    expect(lines.join('\n')).not.toContain('##[');
  });

  /** Commits one file, moves it on a branch, and returns what the changes job prints for the move. */
  const outputsForMove = (from: string, to: string): string[] => {
    repo = makeTempRepo();
    repo.write(from, 'one\ntwo\nthree\n');
    repo.write(to.replace(/[^/]*$/, 'keep.md'), 'keep\n');
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: base']);
    repo.run(['switch', '-q', '-c', 'feature']);
    repo.run(['mv', from, to]);
    repo.run(['commit', '-q', '-m', 'refactor: move']);
    return execFileSync(
      process.execPath,
      [resolve('scripts/changes.mjs'), '--base', 'main', '--head', 'feature'],
      { cwd: repo.root, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '' } },
    ).split('\n');
  };

  it('sees the old path of Worker code moved into the handbook', () => {
    const outputs = outputsForMove('apps/worker/x.ts', 'handbook/x.md');
    expect(outputs).toContain('docs_only=false');
    expect(outputs).toContain('compat=true');
  });

  it('sees the old path of a migration moved out of packages/', () => {
    const outputs = outputsForMove(
      'packages/db/migrations/ledger/0002_add.sql',
      'handbook/0002_add.md',
    );
    expect(outputs).toContain('docs_only=false');
    expect(outputs).toContain('compat=true');
  });

  it('still reports a move inside the handbook as documentation only', () => {
    const outputs = outputsForMove('handbook/x.md', 'handbook/pages/y.md');
    expect(outputs).toContain('docs_only=true');
    expect(outputs).toContain('compat=false');
  });
});
