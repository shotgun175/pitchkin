import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import playwrightConfig from '../../e2e/playwright.config';
import policyConfig from '../../e2e/policy.config';
import vitestConfig from '../../vitest.config';
import { workflowProblems } from '../workflow-lint.mjs';

const CI = '.github/workflows/ci.yml';
const JOBS = [
  'changes',
  'static',
  'dco',
  'commit-lint',
  'pr-metadata',
  'dependency-review',
  'engine',
  'worker',
  'compat',
  'app-build',
  'app-browser',
  'app',
  'e2e-parts',
  'e2e',
  'windows',
  'ci-ok',
];
/** Of a suite that runs in parts, the job that keeps its name, with all that this job sums up. */
const GATES: Record<string, string[]> = {
  app: ['app-build', 'app-browser'],
  e2e: ['changes', 'e2e-parts'],
};
/**
 * Timeouts in minutes: the spec's, and 2, 2 and 5 where it gives none. A part takes about 10, and 7 more when
 * the system packages of its browser need both of their tries.
 */
const TIMEOUTS: Record<string, number> = {
  changes: 1,
  static: 10,
  dco: 1,
  'commit-lint': 2,
  'pr-metadata': 2,
  'dependency-review': 5,
  engine: 10,
  worker: 15,
  compat: 15,
  'app-build': 20,
  'app-browser': 20,
  app: 1,
  'e2e-parts': 20,
  e2e: 1,
  windows: 15,
  'ci-ok': 1,
};

/** Returns each job's lines, keyed by its id (two-space keys under jobs:), without the comment over the next. */
function jobBlocks(text: string): Map<string, string[]> {
  const blocks = new Map<string, string[]>();
  let current = '';
  let inJobs = false;
  for (const line of text.split('\n')) {
    if (line === 'jobs:') {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;
    const key = /^ {2}([a-z0-9-]+):\s*$/.exec(line);
    if (key) {
      current = key[1] ?? '';
      blocks.set(current, []);
    } else if (current !== '' && !line.startsWith('  # ')) {
      blocks.get(current)?.push(line);
    }
  }
  return blocks;
}

/** Returns the steps of a job. */
function stepsOf(block: readonly string[]): string[] {
  const text = block.join('\n');
  return text
    .slice(text.indexOf('\n    steps:\n'))
    .split(/^ {6}- /m)
    .slice(1);
}

/**
 * The steps that say whether the code is good, word for word: with a condition, another shell or "|| true" one
 * of them could be green and prove nothing.
 */
const SUITES: Record<string, string[]> = {
  static: ['run: npm run typecheck', 'run: npm run lint', 'run: npm run test:scripts'],
  engine: ['run: npm run test:engine'],
  worker: ['run: npm run test:worker', 'run: npm run test:db'],
  'app-build': [
    'run: npm run build',
    'run: npx --no-install vitest run --project app-node',
    'run: npm run test:policy',
    'run: npm run build:e2e',
  ],
  'app-browser': [
    'run: npx --no-install vitest run --project "app-browser ($BROWSER)" --shard="$SHARD"',
  ],
  'e2e-parts': [
    `env:
          BUILDS: \${{ matrix.builds }}
        run: |
          if [ "$BUILDS" = all ]; then npm run build:e2e; else node scripts/app-build.mjs --env e2e; fi`,
    `env:
          PROJECTS: \${{ join(matrix.projects, ' ') }}
          TESTS: \${{ matrix.tests }}
          SHARD: \${{ matrix.shard }}
          E2E_ROUTES: \${{ needs.changes.outputs.routes }}
        run: |
          read -ra projects <<< "$PROJECTS"
          npm run test:e2e -- "\${projects[@]/#/--project=}" "$TESTS" --shard="$SHARD"`,
  ],
  windows: [
    'run: npm run typecheck',
    'run: npm run lint',
    'run: npm run test:windows',
    'run: npm run build',
    'run: npm run check:build',
  ],
};

/** Returns the parts under matrix.include of a job, each with its values as they are written. */
function partsOf(block: readonly string[]): Record<string, string>[] {
  const parts: Record<string, string>[] = [];
  for (const line of block) {
    const found = /^ {10}(- | {2})([a-z]+): (.+)$/.exec(line);
    if (line === '    steps:') break;
    if (!found) continue;
    if (found[1] === '- ') parts.push({});
    Object.assign(parts.at(-1) ?? {}, { [found[2] ?? '']: found[3] });
  }
  return parts;
}

/** Reads a list in square brackets. */
const listOf = (value = ''): string[] => value.replace(/^\[|\]$/g, '').split(', ');

/** Says whether these are all the parts of one suite, such as 1/3, 2/3 and 3/3, each of them once. */
function isWhole(shards: readonly (string | undefined)[]): boolean {
  const count = shards.length;
  return count > 0 && shards.toSorted().join() === shards.map((_, n) => `${n + 1}/${count}`).join();
}

describe('ci.yml (spec 12.8)', () => {
  const text = readFileSync(CI, 'utf8');
  const jobs = jobBlocks(text);

  it('follows every workflow rule', () => {
    expect(workflowProblems(CI, text)).toEqual([]);
  });

  it('has exactly the jobs of spec 12.8, each with its timeout', () => {
    expect([...jobs.keys()]).toEqual(JOBS);
    for (const [id, minutes] of Object.entries(TIMEOUTS)) {
      expect(jobs.get(id), id).toContain(`    timeout-minutes: ${minutes}`);
    }
  });

  it('runs the four pull-request-only jobs on pull requests only (T1)', () => {
    for (const id of ['dco', 'commit-lint', 'pr-metadata', 'dependency-review']) {
      expect(jobs.get(id), id).toContain("    if: github.event_name == 'pull_request'");
    }
  });

  it('makes ci-ok always run and need every other job', () => {
    const block = jobs.get('ci-ok') ?? [];
    expect(block).toContain('    if: always()');
    const needs = block
      .filter((line) => /^ {6}- [a-z0-9-]+$/.test(line))
      .map((line) => line.trim().slice(2));
    expect(needs).toEqual(JOBS.slice(0, -1));
  });

  it('hands ci-ok the results and the event, without which no skip passes, and heeds its answer', () => {
    const block = jobs.get('ci-ok') ?? [];
    const steps = stepsOf(block);
    expect(steps).toHaveLength(3);
    expect(steps[0]).toMatch(
      /^uses: actions\/checkout@\S+ # \S+\n {8}with:\n {10}persist-credentials: false\n$/,
    );
    expect(steps[1]).toMatch(
      /^uses: actions\/setup-node@\S+ # \S+\n {8}with:\n {10}node-version-file: \.nvmrc\n$/,
    );
    expect(steps[2]?.trimEnd()).toBe(
      `name: Sum up every job
        env:
          NEEDS: \${{ toJSON(needs) }}
          EVENT: \${{ github.event_name }}
        run: node scripts/ci-ok.mjs`,
    );
    expect(block.join('\n').match(/\bif:/g)).toHaveLength(1);
  });

  it.each(Object.entries(SUITES))(
    'runs the suites of %s as they are written here',
    (id, suites) => {
      const steps = stepsOf(jobs.get(id) ?? []).map((step) => step.trimEnd());
      for (const suite of suites)
        expect(
          steps.filter((step) => step === suite),
          suite,
        ).toHaveLength(1);
    },
  );

  it('has a condition only at the steps named here, and lets only the mending of apt fail', () => {
    const conditions = [...jobs].flatMap(([id, block]) =>
      stepsOf(block).flatMap((step) => {
        const found = /^(?: {8})?if: (.+)$/m.exec(step)?.[1];
        return found === undefined ? [] : [`${id}: ${found}`];
      }),
    );
    const install = "steps.browsers.outputs.cache-hit != 'true'";
    expect(conditions).toEqual([
      `engine: ${install}`,
      "compat: steps.base.outputs.tag == '' || needs.changes.outputs.compat != 'true'",
      "compat: steps.base.outputs.tag != '' && needs.changes.outputs.compat == 'true'",
      `app-build: ${install}`,
      'app-build: failure()',
      `app-browser: ${install}`,
      `e2e-parts: ${install}`,
      'e2e-parts: failure()',
      "e2e-parts: always() && matrix.part == 'phone-sweep'",
      'e2e-parts: always()',
    ]);
    const forgiven = text.split('\n').filter((line) => /\|\| *(?:true|:)|set \+e/.test(line));
    expect(new Set(forgiven.map((line) => line.trim()))).toEqual(
      new Set(['deps || { sudo timeout -k 10 60 dpkg --configure -a || true; deps; }']),
    );
  });

  it('asks what changed only for a pull request to main, and takes everything for changed otherwise', () => {
    // A check belongs to the commit, whatever the pull request compares it with. One to another branch may
    // change texts alone and still hold all the code of that branch.
    const step = stepsOf(jobs.get('changes') ?? []).find((one) => one.startsWith('id: classify\n'));
    expect(step?.trimEnd()).toBe(`id: classify
        name: Classify the change
        env:
          EVENT: \${{ github.event_name }}
          BASE_REF: \${{ github.event.pull_request.base.ref }}
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
        run: |
          if [ "$EVENT" = "pull_request" ] && [ "$BASE_REF" = "main" ]; then
            node scripts/changes.mjs --base "$BASE_SHA" --head "$HEAD_SHA"
          else
            node scripts/changes.mjs --all
          fi`);
  });

  it('checks out the whole history in static, so the release checks see every v* tag (Review Focus 4)', () => {
    const block = jobs.get('static') ?? [];
    const checkout = block.findIndex((line) => line.includes('uses: actions/checkout@'));
    expect(checkout).toBeGreaterThanOrEqual(0);
    const next = block.findIndex((line, index) => index > checkout && line.startsWith('      - '));
    expect(block.slice(checkout, next === -1 ? block.length : next)).toContain(
      '          fetch-depth: 0',
    );
  });

  it('runs every check:* script of package.json as a step, the release checks included', () => {
    const scripts = (
      JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    ).scripts;
    const checks = Object.keys(scripts).filter((name) => name.startsWith('check:'));
    expect(checks).toEqual(expect.arrayContaining(['check:migrations', 'check:append-only']));
    // Three need the built app, the Worker's bundle because it is uploaded with it. The others are in static.
    const elsewhere: Record<string, string> = {
      'check:bundle': 'app-build',
      'check:build': 'app-build',
      'check:size': 'app-build',
    };
    for (const name of checks)
      expect(jobs.get(elsewhere[name] ?? 'static'), name).toContain(`      - run: npm run ${name}`);
  });

  it('builds the app before it checks the build, its sizes and the Worker, and tries its policy', () => {
    const block = jobs.get('app-build') ?? [];
    const build = block.indexOf('      - run: npm run build');
    expect(build).toBeGreaterThanOrEqual(0);
    for (const name of ['check:build', 'check:size', 'check:bundle', 'test:policy']) {
      expect(block.indexOf(`      - run: npm run ${name}`), name).toBeGreaterThan(build);
      // The sizes and the Worker's bundle are the same on every machine, so one job is enough for them.
      const times = name === 'check:build' ? 3 : 2;
      expect(text.split(`npm run ${name}\n`), name).toHaveLength(times);
    }
    // The other builds that people make; each part of e2e makes for itself what it needs.
    expect(block).toContain('      - run: npm run build:e2e');
    const steps = stepsOf(block);
    const at = (part: string): number => steps.findIndex((step) => step.includes(part));
    const emulator = at('run: npm ci --ignore-scripts --prefix tools/firebase-emulator');
    expect(emulator).toBeGreaterThanOrEqual(0);
    expect(emulator).toBeLessThan(at('run: npm run test:policy'));
    const engines = (policyConfig.projects ?? []).map(({ use }) => use?.browserName);
    expect(steps[at('playwright install ')]).toContain(`playwright install ${engines.join(' ')}\n`);
    // One key holds one set of browsers.
    expect(block.some((line) => /^ {10}key: playwright-.*-all$/.test(line))).toBe(true);
  });

  it('builds the app on Windows too, after the tests', () => {
    const block = jobs.get('windows') ?? [];
    const tests = block.indexOf('      - run: npm run test:windows');
    expect(tests).toBeGreaterThanOrEqual(0);
    expect(block.slice(tests + 1, tests + 3)).toEqual([
      '      - run: npm run build',
      '      - run: npm run check:build',
    ]);
  });

  it('gives the browser suites the emulator, the build and the changed routes, and skips all of it for texts', () => {
    const block = jobs.get('e2e-parts') ?? [];
    expect(block).toContain('    needs: changes');
    expect(block).toContain("    if: needs.changes.outputs.docs_only != 'true'");
    const steps = stepsOf(block);
    const at = (part: string): number => steps.findIndex((step) => step.includes(part));
    const packages = at('run: npm ci --ignore-scripts\n');
    const emulator = at('run: npm ci --ignore-scripts --prefix tools/firebase-emulator');
    const build = at('BUILDS: ${{ matrix.builds }}');
    const suite = at('npm run test:e2e -- "${projects[@]/#/--project=}" "$TESTS" --shard="$SHARD"');
    expect(packages).toBeGreaterThanOrEqual(0);
    expect(emulator).toBeGreaterThan(packages);
    expect(build).toBeGreaterThan(packages);
    expect(suite).toBeGreaterThan(Math.max(emulator, build));
  });

  it('runs every end-to-end test of every project in one part, with the engines it needs', () => {
    const parts = partsOf(jobs.get('e2e-parts') ?? []);
    const projects = playwrightConfig.projects ?? [];
    expect(new Set(parts.flatMap((part) => listOf(part['projects'])))).toEqual(
      new Set(projects.map(({ name }) => name)),
    );
    for (const { name = '' } of projects) {
      const shards = new Map<string, (string | undefined)[]>();
      for (const { projects: list, tests = '', shard } of parts)
        if (listOf(list).includes(name)) shards.set(tests, [...(shards.get(tests) ?? []), shard]);
      for (const [tests, found] of shards) expect(isWhole(found), `${name} ${tests}`).toBe(true);
      // Either all of the tests, or some and then all the others.
      const [some = '', others, ...more] = [...shards.keys()].toSorted();
      const word = /^--grep(?:-invert)?=(.+)$/.exec(some)?.[1];
      expect(more, name).toEqual([]);
      if (others === undefined) expect(some, name).toBe('--grep=.');
      else expect([some, others], name).toEqual([`--grep-invert=${word}`, `--grep=${word}`]);
    }
    const engineOf = new Map(
      projects.map(({ name, use }) => [
        name ?? '',
        (use?.browserName ?? use?.defaultBrowserType) as string,
      ]),
    );
    for (const part of parts)
      expect(new Set(listOf(part['browsers'])), part['part']).toEqual(
        new Set(listOf(part['projects']).map((name) => engineOf.get(name))),
      );
  });

  it('ends a browser suite that stands still before its job is over, so that it can say so', async () => {
    const limits = async (): Promise<(number | undefined)[]> => {
      vi.resetModules();
      const all = [
        await import('../../e2e/playwright.config'),
        await import('../../e2e/policy.config'),
      ];
      return all.map((one) => one.default.globalTimeout);
    };
    vi.stubEnv('CI', '');
    vi.stubEnv('POLICY_WALK', undefined);
    try {
      expect(await limits()).toEqual([undefined, undefined]);
      vi.stubEnv('CI', 'true');
      const [parts = 0, policy = 0] = (await limits()).map((ms = 0) => ms / 60_000);
      // A part may take 10 minutes, and what comes before the tests takes some of the time of the job.
      expect(parts).toBeGreaterThan(10);
      expect(parts).toBeLessThanOrEqual((TIMEOUTS['e2e-parts'] ?? 0) - 6);
      // The policy shares its job with the build and the node tests of the app.
      expect(policy).toBeGreaterThanOrEqual(5);
      expect(policy).toBeLessThanOrEqual((TIMEOUTS['app-build'] ?? 0) / 2);
      // The whole walk of the night takes about four minutes on a fast computer, and longer on those of GitHub.
      vi.stubEnv('POLICY_WALK', 'all');
      expect((await limits())[1]).toBe(15 * 60_000);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('makes the builds for an update where the tests of an update run', () => {
    const spec = readFileSync('e2e/specs/service-worker.spec.ts', 'utf8');
    const project = /project\.name !== '([^']+)'/.exec(spec)?.[1] ?? '';
    const parts = partsOf(jobs.get('e2e-parts') ?? []);
    const needs = parts.filter(({ projects }) => listOf(projects).includes(project));
    expect(needs).not.toEqual([]);
    expect(needs.map(({ builds }) => builds)).toEqual(needs.map(() => 'all'));
  });

  it('runs every test of the app in one part', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['test:app']).toBe('vitest run --project app-node --project app-browser');
    expect(jobs.get('app-build')).toContain(
      '      - run: npx --no-install vitest run --project app-node',
    );
    const block = jobs.get('app-browser') ?? [];
    expect(block).toContain(
      '      - run: npx --no-install vitest run --project "app-browser ($BROWSER)" --shard="$SHARD"',
    );
    expect(block).toContain('      BROWSER: ${{ matrix.browser }}');
    expect(block).toContain('      SHARD: ${{ matrix.shard }}');
    type Project = { test?: { name?: string; browser?: { instances?: { browser: string }[] } } };
    const project = ((vitestConfig.test?.projects ?? []) as Project[]).find(
      ({ test }) => test?.name === 'app-browser',
    );
    const browsers = (project?.test?.browser?.instances ?? []).map(({ browser }) => browser);
    const parts = partsOf(block);
    expect(browsers).not.toEqual([]);
    expect(new Set(parts.map(({ browser }) => browser))).toEqual(new Set(browsers));
    for (const name of browsers)
      expect(
        isWhole(parts.filter(({ browser }) => browser === name).map(({ shard }) => shard)),
        name,
      ).toBe(true);
  });

  it('ends no part because another one failed, and keeps four of the 20 places of a free account free', () => {
    let places = 0;
    for (const [id, block] of jobs) {
      const parts = partsOf(block).length;
      expect(block.includes('    strategy:'), id).toBe(parts > 0);
      if (parts > 0) expect(block, id).toContain('      fail-fast: false');
      // The short jobs are over before the browser suites begin. The jobs of CodeQL, which GitHub starts for
      // every pull request too, are in no file here: they take of the four that stay free.
      if ((TIMEOUTS[id] ?? 0) > 5) places += Math.max(1, parts);
    }
    expect(places).toBeLessThanOrEqual(16);
  });

  describe('the jobs that sum up others', () => {
    /** Runs one of them as GitHub would, with these results of the jobs that it needs. */
    const run = (id: string, needs: object, event = ''): number | null => {
      const command = /^ {8}run: (.+)$/m.exec(stepsOf(jobs.get(id) ?? []).at(-1) ?? '')?.[1] ?? '';
      const [program, ...args] = command.split(' ');
      expect(program).toBe('node');
      return spawnSync(process.execPath, args, {
        env: { ...process.env, EVENT: event, GITHUB_JOB: id, NEEDS: JSON.stringify(needs) },
      }).status;
    };
    const texts = { result: 'success', outputs: { docs_only: 'true' } };
    const code = { result: 'success', outputs: { docs_only: 'false' } };

    it.each(Object.entries(GATES))('%s always runs, and needs every part', (id, parts) => {
      const block = jobs.get(id) ?? [];
      const text = block.join('\n');
      expect(text).toContain(
        `\n    if: always()\n    needs:\n${parts.map((part) => `      - ${part}\n`).join('')}    runs-on:`,
      );
      // Whoever adds a job of this suite and forgets it here has a part that nobody asks for.
      const own = JOBS.filter((job) => job.startsWith(`${id}-`));
      expect(parts.filter((part) => part !== 'changes')).toEqual(own);
      const steps = stepsOf(block);
      expect(steps).toHaveLength(3);
      expect(steps.at(-1)).toBe(
        'name: Sum up the parts\n        env:\n          NEEDS: ${{ toJSON(needs) }}\n        run: node scripts/ci-ok.mjs\n',
      );
      // A step or a job with a condition could be skipped, and a skipped step is no failure.
      expect(text.match(/\bif:/g)).toHaveLength(1);
    });

    it.each(Object.entries(GATES))(
      '%s is as red as any of its parts',
      (id, parts) => {
        const all = Object.fromEntries(
          parts.map((part) => [part, part === 'changes' ? code : { result: 'success' }]),
        );
        expect(run(id, all)).toBe(0);
        for (const part of parts)
          for (const result of ['failure', 'cancelled', 'skipped', ''])
            expect(run(id, { ...all, [part]: { ...all[part], result } }), `${part} ${result}`).toBe(
              1,
            );
        expect(run(id, {})).toBe(1);
      },
      60_000,
    );

    it('ci-ok is as red as any job, and excuses only those that are meant to be skipped', () => {
      for (const [changes, excused] of [
        [code, []],
        [texts, ['e2e-parts']],
      ] as const) {
        const all = Object.fromEntries(
          JOBS.slice(0, -1).map((id) => [id, id === 'changes' ? changes : { result: 'success' }]),
        );
        expect(run('ci-ok', all, 'pull_request')).toBe(0);
        for (const id of Object.keys(all))
          for (const result of ['failure', 'cancelled', 'skipped', '']) {
            const isExcused = result === 'skipped' && (excused as readonly string[]).includes(id);
            const needs = { ...all, [id]: { ...all[id], result } };
            expect(run('ci-ok', needs, 'pull_request'), `${id} ${result}`).toBe(isExcused ? 0 : 1);
          }
      }
      expect(run('ci-ok', {}, 'pull_request')).toBe(1);
    }, 120_000);

    it('lets the browser suites be skipped for texts alone, and nothing else of them', () => {
      expect(run('e2e', { changes: texts, 'e2e-parts': { result: 'skipped' } })).toBe(0);
      expect(run('e2e', { changes: texts, 'e2e-parts': { result: 'failure' } })).toBe(1);
      expect(run('e2e', { changes: code, 'e2e-parts': { result: 'skipped' } })).toBe(1);
      expect(
        run('e2e', {
          changes: { ...texts, result: 'failure' },
          'e2e-parts': { result: 'skipped' },
        }),
      ).toBe(1);
    });

    it('is the only reason for a job to have a condition, but for those of pull requests', () => {
      const conditions = [...jobs].flatMap(([id, block]) =>
        block.filter((line) => line.startsWith('    if: ')).map((line) => `${id}${line.slice(7)}`),
      );
      expect(conditions).toEqual([
        "dco github.event_name == 'pull_request'",
        "commit-lint github.event_name == 'pull_request'",
        "pr-metadata github.event_name == 'pull_request'",
        "dependency-review github.event_name == 'pull_request'",
        'app always()',
        "e2e-parts needs.changes.outputs.docs_only != 'true'",
        'e2e always()',
        'ci-ok always()',
      ]);
    });
  });

  it('keeps the pictures of every screen for 14 days, on every run of the part that takes them', () => {
    const block = jobs.get('e2e-parts') ?? [];
    const steps = stepsOf(block);
    const pictures = steps.filter((step) => step.includes('name: phone-screens'));
    expect(pictures).toHaveLength(1);
    // A red run has pictures too, and then they are wanted most.
    expect(pictures[0]).toMatch(
      /^if: always\(\) && matrix\.part == 'phone-sweep'\n {8}uses: actions\/upload-artifact@/,
    );
    expect(pictures[0]).toContain('          path: e2e/__screenshots__/\n');
    expect(pictures[0]).toMatch(/^ {10}retention-days: 14$/m);
    const suite = steps.findIndex((step) => step.includes('npm run test:e2e'));
    expect(steps.indexOf(pictures[0] ?? '')).toBeGreaterThan(suite);
    // Two parts cannot give files to one download, so this one makes all the pictures alone.
    const sweeps = partsOf(block).filter(({ tests }) => tests === '--grep=sweep.spec.ts');
    expect(sweeps).toEqual([
      expect.objectContaining({ part: 'phone-sweep', projects: '[iphone-webkit]', shard: '1/1' }),
    ]);
  });

  it('installs WebKit for engine-webkit before the engine tests, cached by Playwright version', () => {
    const block = jobs.get('engine') ?? [];
    const install = block.findIndex(
      (line) => line.trim() === 'run: npx --no-install playwright install webkit',
    );
    expect(install).toBeGreaterThanOrEqual(0);
    expect(block.some((line) => /^ {10}key: playwright-.*-webkit$/.test(line))).toBe(true);
    expect(install).toBeLessThan(block.indexOf('      - run: npm run test:engine'));
  });

  it('gives the system packages of a browser 3 minutes and one more try, as root, wherever it asks for them', () => {
    const asks = text.split('\n').filter((line) => line.includes('install-deps'));
    // apt runs as root, so only root can end it; one that lives on keeps its lock from the second try.
    const line = (browser: string): string =>
      `          deps() { sudo timeout -k 10 180 "$(command -v node)" node_modules/playwright/cli.js install-deps ${browser}; }`;
    expect(asks).toEqual([
      line('webkit'),
      line('chromium webkit firefox'),
      line('"$BROWSER"'),
      line('"${browsers[@]}"'),
    ]);
    // With this option the install of a browser would start apt itself, without a limit.
    expect(text).not.toContain('--with-deps');
    // A cached browser needs the packages as well, so no step asks for the cache but the install of the browser.
    const own = {
      engine: ['run: |'],
      'app-build': ['run: |'],
      'app-browser': ['run: |'],
      'e2e-parts': ['env:', "BROWSERS: ${{ join(matrix.browsers, ' ') }}", 'run: |'],
    };
    const tests = {
      engine: 'run: npm run test:engine',
      'app-build': 'run: npm run test:policy',
      'app-browser': 'run: npx --no-install vitest run',
      'e2e-parts': 'npm run test:e2e',
    };
    for (const id of Object.keys(own) as (keyof typeof own)[]) {
      const steps = stepsOf(jobs.get(id) ?? []);
      const at = steps.findIndex((step) => step.includes('install-deps'));
      const lines = (steps[at] ?? '')
        .trimEnd()
        .split('\n')
        .map((found) => found.trim());
      expect(lines.slice(0, own[id].length), id).toEqual(own[id]);
      expect(lines.slice(own[id].length, -2), id).toEqual(
        id === 'e2e-parts' ? ['read -ra browsers <<< "$BROWSERS"'] : [],
      );
      // What the limit ended may have been in the middle of a package, which dpkg has to finish first.
      expect(lines.at(-1), id).toBe(
        'deps || { sudo timeout -k 10 60 dpkg --configure -a || true; deps; }',
      );
      expect(at, id).toBeGreaterThan(
        steps.findIndex((step) => step.includes('playwright install ')),
      );
      expect(at, id).toBeLessThan(steps.findIndex((step) => step.includes(tests[id])));
    }
  });

  it('lets no step fail without a word', () => {
    expect(text).not.toContain('continue-on-error');
  });

  it('runs the last release on the migrations of today in compat, with its packages in place', () => {
    const scripts = (
      JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    ).scripts;
    expect(scripts['test:compat']).toBe('node scripts/compat.mjs');
    const block = jobs.get('compat') ?? [];
    const run = block.indexOf('          npm run test:compat -- "$TAG"');
    expect(block[run - 1]).toBe('          npm ci --ignore-scripts');
  });

  it('runs the database tests in worker, after the Worker tests', () => {
    const block = jobs.get('worker') ?? [];
    const worker = block.indexOf('      - run: npm run test:worker');
    expect(worker).toBeGreaterThanOrEqual(0);
    expect(block.indexOf('      - run: npm run test:db')).toBeGreaterThan(worker);
  });
});
