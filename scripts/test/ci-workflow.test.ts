import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
  'app',
  'e2e',
  'windows',
  'ci-ok',
];
/** Timeouts in minutes: the spec's, and 2, 2 and 5 where it gives none. */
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
  app: 15,
  e2e: 20,
  windows: 15,
  'ci-ok': 1,
};

/** Returns each job's lines, keyed by its id (two-space keys under jobs:). */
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
    } else if (current !== '') {
      blocks.get(current)?.push(line);
    }
  }
  return blocks;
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

  it('hands ci-ok the results and the event, without which no skip passes', () => {
    const block = jobs.get('ci-ok') ?? [];
    expect(block).toContain('          NEEDS: ${{ toJSON(needs) }}');
    expect(block).toContain('          EVENT: ${{ github.event_name }}');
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
      'check:bundle': 'app',
      'check:build': 'app',
      'check:size': 'app',
    };
    for (const name of checks)
      expect(jobs.get(elsewhere[name] ?? 'static'), name).toContain(`      - run: npm run ${name}`);
  });

  it('builds the app before it checks the build, its sizes and the Worker, each once', () => {
    const block = jobs.get('app') ?? [];
    const build = block.indexOf('      - run: npm run build');
    expect(build).toBeGreaterThanOrEqual(0);
    for (const name of ['check:build', 'check:size', 'check:bundle']) {
      expect(block.indexOf(`      - run: npm run ${name}`), name).toBeGreaterThan(build);
      expect(text.split(`npm run ${name}\n`), name).toHaveLength(2);
    }
  });

  it('gives the browser suites the emulator, the build and the changed routes, and skips all of it for texts', () => {
    const block = (jobs.get('e2e') ?? []).join('\n');
    const steps = block.split(/^ {6}- /m).slice(1);
    const at = (part: string): number => steps.findIndex((step) => step.includes(part));
    const packages = at('run: npm ci --ignore-scripts\n');
    const emulator = at('run: npm ci --ignore-scripts --prefix tools/firebase-emulator');
    const build = at('run: npm run build:e2e');
    const suite = at('run: npm run test:e2e -- --project="$PROJECT"');
    expect(packages).toBeGreaterThanOrEqual(0);
    expect(emulator).toBeGreaterThan(packages);
    expect(build).toBeGreaterThan(packages);
    expect(suite).toBeGreaterThan(Math.max(emulator, build));
    for (const step of [emulator, build, suite])
      expect(steps[step]).toMatch(/^if: env\.RUN_E2E == 'true'\n/);
    expect(steps[suite]).toContain('          E2E_ROUTES: ${{ needs.changes.outputs.routes }}\n');
  });

  it('keeps the pictures of every screen for 14 days, on every run of the phone project', () => {
    const block = (jobs.get('e2e') ?? []).join('\n');
    const steps = block.split(/^ {6}- /m).slice(1);
    const pictures = steps.filter((step) => step.includes('name: phone-screens'));
    expect(pictures).toHaveLength(1);
    // A red run has pictures too, and then they are wanted most.
    expect(pictures[0]).toMatch(
      /^if: always\(\) && env\.RUN_E2E == 'true' && matrix\.project == 'iphone-webkit'\n {8}uses: actions\/upload-artifact@/,
    );
    expect(pictures[0]).toContain('          path: e2e/__screenshots__/\n');
    expect(pictures[0]).toMatch(/^ {10}retention-days: 14$/m);
    const suite = steps.findIndex((step) => step.includes('npm run test:e2e'));
    expect(steps.indexOf(pictures[0] ?? '')).toBeGreaterThan(suite);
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
    expect(asks).toEqual([line('webkit'), line('"$BROWSER"')]);
    // With this option the install of a browser would start apt itself, without a limit.
    expect(text).not.toContain('--with-deps');
    // A cached browser needs the packages as well, so no step asks for the cache but the install of the browser.
    const own = { engine: ['run: |'], e2e: ["if: env.RUN_E2E == 'true'", 'env:'] };
    const tests = { engine: 'run: npm run test:engine', e2e: 'run: npm run test:e2e' };
    for (const id of ['engine', 'e2e'] as const) {
      const steps = (jobs.get(id) ?? [])
        .join('\n')
        .split(/^ {6}- /m)
        .slice(1);
      const at = steps.findIndex((step) => step.includes('install-deps'));
      const lines = (steps[at] ?? '')
        .trimEnd()
        .split('\n')
        .map((found) => found.trim());
      expect(lines.slice(0, own[id].length), id).toEqual(own[id]);
      expect(lines.at(-3), id).toBe('run: |');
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
