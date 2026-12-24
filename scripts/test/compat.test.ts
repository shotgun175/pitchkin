import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dropLinks, leftOut, main, type RunStep } from '../compat.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

const LEDGER = 'packages/db/migrations/ledger';

let repo: TempRepo;
/** The folder for temporary files, and one beside it that nobody may touch. */
let temp = '';
let others = '';
let lines: string[] = [];
/** The commands of a run: each with its folder, and what the release held at that time. */
let steps: { command: string; args: string[]; migrations: string[] }[] = [];
beforeEach(() => {
  repo = makeTempRepo();
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'pitchkin temp ')));
  others = mkdtempSync(join(tmpdir(), 'pitchkin others '));
  writeFileSync(join(others, 'kept.txt'), 'kept');
  writeFileSync(join(temp, 'kept.txt'), 'kept');
  [lines, steps] = [[], []];

  repo.write(`${LEDGER}/0001_ledger.sql`, 'SELECT 1;\n');
  repo.write('apps/worker/test/routes/health.test.ts', 'released\n');
  repo.write('apps/worker/test/inventory/inventory.test.ts', 'released\n');
  repo.run(['add', '.']);
  repo.run(['commit', '-q', '-m', 'one']);
  repo.run(['tag', 'v1.0.0']);
  // What came after the release: a migration, not even committed, and a change of a test.
  repo.write(`${LEDGER}/0002_more.sql`, 'SELECT 2;\n');
  repo.write('apps/worker/test/routes/health.test.ts', 'newer\n');
});
afterEach(() => {
  repo.remove();
  for (const folder of [temp, others]) rmSync(folder, { recursive: true, force: true });
});

/** Commands that do nothing but note what they see, and end with a code; npm links a package as npm does. */
const fakes =
  (codes: { npm?: number | 'throws'; node?: number } = {}): RunStep =>
  (command, args, cwd) => {
    expect(readFileSync(join(cwd, 'apps/worker/test/routes/health.test.ts'), 'utf8')).toBe(
      'released\n',
    );
    steps.push({ command, args, migrations: readdirSync(join(cwd, LEDGER)) });
    if (command === 'npm') {
      mkdirSync(join(cwd, 'node_modules', '@pitchkin'), { recursive: true });
      symlinkSync(others, join(cwd, 'node_modules', '@pitchkin', 'db'), 'junction');
    }
    const code = codes[command] ?? 0;
    return code === 'throws' ? Promise.reject(new Error('it broke')) : Promise.resolve(code);
  };
const compat = (args: string[], run: RunStep = fakes()): Promise<number> =>
  main(args, { root: repo.root, temp, run, print: (line) => void lines.push(line) });

/** Checks that nothing of a run is left, and that nothing else is gone. */
function expectClean(): void {
  expect(readdirSync(temp)).toEqual(['kept.txt']);
  expect(readFileSync(join(others, 'kept.txt'), 'utf8')).toBe('kept');
  expect(repo.run(['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(1);
  expect(existsSync(join(repo.root, LEDGER, '0002_more.sql'))).toBe(true);
}

describe('compat', () => {
  it('runs the tests of the release on the migrations of today, without those of its schema', async () => {
    expect(await compat(['v1.0.0'])).toBe(0);
    expect(steps).toEqual([
      { command: 'npm', args: ['ci', '--ignore-scripts'], migrations: ['0001_ledger.sql'] },
      {
        command: 'node',
        args: [
          expect.stringMatching(/release[\\/]node_modules[\\/]vitest[\\/]vitest\.mjs$/),
          ...['run', '--project', 'worker'],
          '--exclude=apps/worker/test/inventory/inventory.test.ts',
        ],
        migrations: ['0001_ledger.sql', '0002_more.sql'],
      },
    ]);
    expect(lines).toEqual([
      'compat: left out of v1.0.0, since they hold it to its own schema: apps/worker/test/inventory/inventory.test.ts',
      'compat: ok (v1.0.0 on the migrations of today)',
    ]);
    expectClean();
  });

  it('takes away a migration that the release has and today has not', async () => {
    rmSync(join(repo.root, LEDGER, '0001_ledger.sql'));
    expect(await compat(['HEAD'])).toBe(0);
    expect(steps[1]?.migrations).toEqual(['0002_more.sql']);
  });

  it('fails when the tests of the release fail, and clears up', async () => {
    expect(await compat(['v1.0.0'], fakes({ node: 1 }))).toBe(1);
    expect(lines.at(-1)).toBe(
      'compat: the Worker of v1.0.0 does not work with the migrations of today',
    );
    expectClean();
  });

  it('clears up when a step fails or breaks', async () => {
    expect(await compat(['v1.0.0'], fakes({ npm: 1 }))).toBe(1);
    expect(lines).toEqual(['compat: the packages of v1.0.0 could not be installed']);
    expect(steps).toHaveLength(1);
    expectClean();
    expect(await compat(['v1.0.0'], fakes({ npm: 'throws' }))).toBe(1);
    expect(lines.at(-1)).toBe('compat: it broke');
    expectClean();
  });

  it('says how it is used when it gets no tag, or something else', async () => {
    for (const args of [[], ['v1.0.0', 'v1.0.0'], ['--upload-pack=x'], [''], ['v1 && x']]) {
      lines = [];
      expect(await compat(args)).toBe(1);
      expect(lines).toEqual(['Usage: npm run test:compat -- <tag>']);
    }
    expect(steps).toEqual([]);
    expectClean();
  });

  it('refuses a tag that is not there', async () => {
    expect(await compat(['v9.9.9'])).toBe(1);
    expect(lines).toEqual(['compat: this clone has no v9.9.9; run git fetch --tags and try again']);
    expectClean();
  });
});

describe('leftOut', () => {
  it('finds the tests of a schema by a word of their path, and only those of the Worker', () => {
    const kept = [
      'apps/worker/test/routes/table.test.ts',
      'apps/worker/test/routes/unschematic.test.ts',
      'apps/worker/test/inventory/helper.ts',
      'packages/db/test/schema.test.ts',
    ];
    const out = [
      'apps/worker/test/inventory/inventory.test.ts',
      'apps/worker/test/db-schema.test.ts',
      'apps/worker/test/snapshot.test.ts',
      'apps/worker/test/migration-lint.test.ts',
    ];
    expect(leftOut([...kept, ...out])).toEqual(out);
  });
});

describe('dropLinks', () => {
  it('takes the links and leaves what they lead to, and the folders beside them', () => {
    const packages = join(temp, 'node_modules');
    mkdirSync(join(packages, '@pitchkin'), { recursive: true });
    mkdirSync(join(packages, 'vitest'));
    symlinkSync(others, join(packages, '@pitchkin', 'db'), 'junction');
    symlinkSync(others, join(packages, 'web'), 'junction');
    dropLinks(packages);
    expect(readdirSync(packages).sort()).toEqual(['@pitchkin', 'vitest']);
    expect(readdirSync(join(packages, '@pitchkin'))).toEqual([]);
    expect(readdirSync(others)).toEqual(['kept.txt']);
    dropLinks(join(temp, 'not there'));
  });
});
