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
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dropLinks,
  leftOut,
  leftOutByName,
  lostIndexes,
  main,
  runStep,
  type RunStep,
} from '../compat.mjs';
import { ownRoot } from '../lib/git.mjs';
import { migrationFiles } from '../lib/sql.mjs';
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
  // Git names a folder in full, and the one for temporary files may be given by its short name (RUNNER~1).
  temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'pitchkin temp ')));
  others = mkdtempSync(join(tmpdir(), 'pitchkin others '));
  writeFileSync(join(others, 'kept.txt'), 'kept');
  writeFileSync(join(temp, 'kept.txt'), 'kept');
  [lines, steps] = [[], []];

  repo.write(`${LEDGER}/0001_ledger.sql`, 'SELECT 1;\n');
  repo.write('apps/worker/test/routes/health.test.ts', 'released\n');
  repo.write('apps/worker/test/inventory/inventory.test.ts', 'released\n');
  repo.write('apps/worker/test/routes/join.test.ts', "it('stays in its budget', f);\n");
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
/** Where the test's Ctrl+C comes from. */
const terminal = new EventEmitter();
const compat = (args: string[], run: RunStep = fakes()): Promise<number> =>
  main(args, { root: repo.root, temp, run, terminal, print: (line) => void lines.push(line) });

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
          ...['run', '--project', 'worker', '--testNamePattern=^(?!.*\\bbudgets?\\b)'],
          '--exclude=apps/worker/test/inventory/inventory.test.ts',
        ],
        migrations: ['0001_ledger.sql', '0002_more.sql'],
      },
    ]);
    expect(lines).toEqual([
      'compat: left out of v1.0.0, since a migration that only adds may make them fail:',
      'compat:   apps/worker/test/inventory/inventory.test.ts',
      'compat:   apps/worker/test/routes/join.test.ts: stays in its budget',
      'compat: ok (v1.0.0 on the migrations of today)',
    ]);
    expectClean();
  });

  it('takes away a migration that the release has and today has not', async () => {
    rmSync(join(repo.root, LEDGER, '0001_ledger.sql'));
    expect(await compat(['HEAD'])).toBe(0);
    expect(steps[1]?.migrations).toEqual(['0002_more.sql']);
  });

  it('notices an index that the release has and today has not, before it runs anything', async () => {
    repo.write(`${LEDGER}/0001_ledger.sql`, 'CREATE TABLE t (a, b);\nCREATE INDEX t_a ON t (a);\n');
    repo.run(['commit', '-qm', 'two', '--', `${LEDGER}/0001_ledger.sql`]);
    expect(await compat(['HEAD'])).toBe(0);
    [lines, steps] = [[], []];
    repo.write(`${LEDGER}/0002_more.sql`, 'DROP INDEX t_a;\n');
    expect(await compat(['HEAD'])).toBe(1);
    expect(lines).toEqual([
      'compat: the migrations of today have no index t_a as HEAD has it, and no contract migration drops it; the Worker of HEAD would read whole tables',
    ]);
    expect(steps).toEqual([]);
    expectClean();
    // A contract migration may, and the run says so.
    rmSync(join(repo.root, LEDGER, '0002_more.sql'));
    repo.write(`${LEDGER}/0002_more_contract.sql`, 'DROP INDEX t_a;\n');
    lines = [];
    expect(await compat(['HEAD'])).toBe(0);
    expect(lines[0]).toBe(
      'compat: 0002_more_contract.sql drops the index t_a, which HEAD has: see that a rollback to it does not read whole tables',
    );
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

  it.each(['npm', 'node'] as const)(
    'ends when it is stopped during %s, and clears up',
    async (at) => {
      const run: RunStep = (command, args, cwd) => {
        if (command === at) terminal.emit('SIGINT');
        return fakes()(command, args, cwd);
      };
      expect(await compat(['v1.0.0'], run)).toBe(1);
      expect(steps.map(({ command }) => command)).toEqual(at === 'npm' ? ['npm'] : ['npm', 'node']);
      expect(lines).toContain('compat: stopping');
      expect(lines.join()).not.toMatch(/ok|does not work/);
      expect(terminal.listenerCount('SIGINT')).toBe(0);
      expectClean();
    },
  );

  it('clears what a killed run left, and leaves one that still runs', async () => {
    const [dead, alive] = [join(temp, 'pitchkin-compat-dead'), join(temp, 'pitchkin-compat-alive')];
    for (const folder of [dead, alive]) {
      mkdirSync(folder);
      repo.run(['worktree', 'add', '-q', '--detach', join(folder, 'release'), 'v1.0.0']);
      mkdirSync(join(folder, 'release', 'node_modules'));
      symlinkSync(others, join(folder, 'release', 'node_modules', 'web'), 'junction');
    }
    // No process has a number as high as this.
    writeFileSync(join(dead, 'process.txt'), '999999999');
    writeFileSync(join(alive, 'process.txt'), String(process.pid));
    expect(await compat(['v1.0.0'])).toBe(0);
    expect(lines[0]).toBe(`compat: cleared what a stopped run left in ${dead}`);
    expect(readdirSync(temp).sort()).toEqual(['kept.txt', 'pitchkin-compat-alive']);
    expect(repo.run(['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(2);
    expect(readFileSync(join(others, 'kept.txt'), 'utf8')).toBe('kept');
  });

  it('says so when its folder cannot be deleted, and fails', async () => {
    const real = repo.root;
    const run: RunStep = (command, args, cwd) => {
      // Without its repository git cannot forget the release.
      if (command === 'node') rmSync(join(real, '.git', 'HEAD'));
      return fakes()(command, args, cwd);
    };
    expect(await compat(['v1.0.0'], run)).toBe(1);
    expect(lines.at(-1)).toMatch(/^compat: .*pitchkin-compat-\w+ could not be deleted; delete it/);
    expect(lines.join()).not.toContain('compat: ok');
  }, 20_000);

  it('runs its steps without the variables of a git hook', async () => {
    vi.stubEnv('GIT_DIR', join(others, 'nowhere'));
    vi.stubEnv('npm_execpath', '');
    const seen = join(temp, 'seen.txt');
    const write = `require('fs').writeFileSync(${JSON.stringify(seen)}, String(process.env.GIT_DIR))`;
    expect(await runStep('node', ['-e', write], temp)).toBe(0);
    expect(readFileSync(seen, 'utf8')).toBe('undefined');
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

describe('lostIndexes', () => {
  const file = (name: string, text: string) => ({ name, text });
  const before = [file('1.sql', 'CREATE TABLE t (a, b); CREATE INDEX t_a ON t (a);')];

  it('takes one more, and one that is made again as it was', () => {
    const same = 'DROP INDEX t_a; create  index if not exists t_a on t (a);';
    for (const text of ['CREATE INDEX t_b ON t (b);', same])
      expect(lostIndexes(before, [...before, file('2.sql', text)]), text).toEqual([]);
  });

  it('finds one that is gone, or is another one now, and the contract that did it', () => {
    const other = 'DROP INDEX t_a; CREATE INDEX t_a ON t (b);';
    for (const text of ['DROP INDEX t_a;', other]) {
      const lost = (name: string) => lostIndexes(before, [...before, file(name, text)]);
      expect(lost('2.sql')).toEqual([{ index: 't_a', contract: null }]);
      expect(lost('2_contract.sql')).toEqual([{ index: 't_a', contract: '2_contract.sql' }]);
    }
    expect(lostIndexes(before, [])).toEqual([{ index: 't_a', contract: null }]);
  });

  it('finds each index of this repository', () => {
    const files = migrationFiles(ownRoot(), 'ledger');
    const names = files
      .flatMap(({ text }) => [...text.matchAll(/^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+)/gm)])
      .map(([, name = '']) => name);
    expect(names).toContain('passkeys_account');
    for (const name of names) {
      const drop = file('9999_drop.sql', `DROP INDEX ${name};`);
      expect(lostIndexes(files, [...files, drop])).toEqual([{ index: name, contract: null }]);
    }
  });
});

/** The test files of the Worker of this repository, below its folder of tests. */
const workerTests = (): string[] =>
  readdirSync(join(ownRoot(), 'apps/worker/test'), { recursive: true, encoding: 'utf8' })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => path.endsWith('.test.ts'))
    .sort();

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
      'apps/worker/test/budgets/jobs.test.ts',
    ];
    expect(leftOut([...kept, ...out])).toEqual(out);
  });

  it('leaves out these tests of this repository and no other', () => {
    // A test that is left out proves nothing about a rollback. So a longer list needs a reason.
    expect(leftOut(workerTests().map((path) => `apps/worker/test/${path}`))).toEqual(
      [
        'budgets/abuse',
        'budgets/cost-day',
        'budgets/counting',
        'budgets/full-group',
        'budgets/jobs',
        'budgets/metrics',
        'budgets/refusals',
        'dispatcher/heavy-schema',
        'dispatcher/purge-schema',
        'inventory/inventory',
      ].map((path) => `apps/worker/test/${path}.test.ts`),
    );
    const named = workerTests().filter(
      (path) =>
        leftOut([`apps/worker/test/${path}`]).length === 0 &&
        leftOutByName(readFileSync(join(ownRoot(), 'apps/worker/test', path), 'utf8')).length > 0,
    );
    // Of these files only the tests whose name has the word budget.
    expect(named).toEqual(
      [
        'auth/fresh',
        'auth/invites',
        'auth/lost-answer',
        'auth/passkeys',
        'auth/pwned',
        'auth/recovery',
        'auth/reset',
        'auth/signin',
        'auth/signout',
        'auth/signup',
        'dispatcher/budget',
        'push/subscription',
        'routes/bootstrap',
        'routes/history',
        'routes/join',
        'routes/peek',
        'routes/sync',
      ].map((path) => `${path}.test.ts`),
    );
  });
});

describe('leftOutByName', () => {
  it('finds the word in the name of a test, of a list of tests and of a block', () => {
    const text = `it('stays in its budget', f); it('a', f); it.each([1])('the "budget" %s', f);
describe("the budget's row", f); it('budgetary', f); const budget = 'budget';`;
    expect(leftOutByName(text)).toEqual([
      'stays in its budget',
      'the "budget" %s',
      "the budget's row",
    ]);
  });

  it('has every test of the Worker that counts rows written under that word', () => {
    const folder = join(ownRoot(), 'apps/worker/test');
    let counting = 0;
    const unnamed = workerTests()
      .filter((path) => leftOut([`apps/worker/test/${path}`]).length === 0)
      .flatMap((path) => {
        const file = ts.createSourceFile(
          path,
          readFileSync(join(folder, path), 'utf8'),
          ts.ScriptTarget.ES2022,
          true,
        );
        const found: string[] = [];
        // A function that compares with the rows written of a budget, and what calls it.
        const helpers = new Set(['expectBudget']);
        const isHelper = (node: ts.Node): boolean =>
          (ts.isFunctionDeclaration(node) ||
            (ts.isVariableDeclaration(node) &&
              node.initializer !== undefined &&
              ts.isArrowFunction(node.initializer))) &&
          /\bbudget\?\.written\b/.test(node.getText(file));
        const collect = (node: ts.Node): void => {
          if (isHelper(node)) helpers.add((node as ts.VariableDeclaration).name.getText(file));
          ts.forEachChild(node, collect);
        };
        collect(file);
        const look = (node: ts.Node, names: string): void => {
          if (isHelper(node)) return;
          let name = names;
          let counts =
            ts.isPropertyAccessExpression(node) && node.getText(file) === 'budget?.written';
          if (ts.isCallExpression(node)) {
            const [title] = node.arguments;
            const called = node.expression.getText(file);
            if (
              /^(?:it|describe)\b/.test(called) &&
              title !== undefined &&
              ts.isStringLiteralLike(title)
            )
              name += ` ${title.text}`;
            // A comparison with 0 holds with any index.
            const isFixed =
              /\brw\)?\.toBe$/.test(called) && node.arguments[0]?.getText(file) !== '0';
            counts = helpers.has(called) || isFixed;
          }
          if (counts) {
            counting += 1;
            if (!/\bbudgets?\b/.test(name)) found.push(`${path}:${name}`);
          }
          ts.forEachChild(node, (child) => look(child, name));
        };
        look(file, '');
        return found;
      });
    expect(unnamed).toEqual([]);
    expect(counting).toBeGreaterThan(15);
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
