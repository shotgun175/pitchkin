import { describe, expect, it } from 'vitest';
import {
  backupProblems,
  checkoutProblems,
  ciTriggerProblems,
  installProblems,
  listItems,
  runBlocks,
  tokenProblems,
  triggerProblems,
  usesProblems,
  workflowProblems,
} from '../workflow-lint.mjs';

const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const GOOD = [
  'name: demo',
  'on:',
  '  pull_request:',
  '    types: [opened, synchronize, reopened, edited]',
  '  push:',
  '    branches: [main]',
  'permissions: {}',
  'jobs:',
  '  build:',
  '    runs-on: ubuntu-latest',
  '    permissions:',
  '      contents: read',
  '    steps:',
  `      - uses: actions/checkout@${SHA} # v7.0.1`,
  '        with:',
  '          persist-credentials: false',
  '      - name: Install with npm ci',
  '        run: npm ci --ignore-scripts',
  '      - run: |',
  '          npx --no-install vitest run',
  '      - uses: ./.github/actions/local',
].join('\n');
const lines = (text: string): string[] => text.split('\n');

describe('helpers', () => {
  it('finds run blocks, inline and multi-line', () => {
    expect(runBlocks(lines(GOOD))).toEqual([
      [{ line: 18, text: 'npm ci --ignore-scripts' }],
      [{ line: 20, text: 'npx --no-install vitest run' }],
    ]);
  });

  it('splits list items at their dashes', () => {
    expect(listItems(lines(GOOD)).map((item) => item.start)).toEqual([13, 16, 18, 20]);
  });
});

describe('workflowProblems', () => {
  it('passes a workflow that follows every rule', () => {
    expect(workflowProblems('ci.yml', GOOD)).toEqual([]);
  });
});

describe('usesProblems (spec 11.11)', () => {
  it("allows only GitHub's own actions pinned to a full SHA with a version comment, and local actions", () => {
    const text = [
      '      - uses: someone/action@v1',
      '      - uses: actions/checkout@v7',
      `      - uses: actions/cache@${SHA}`,
    ].join('\n');
    const problems = usesProblems('x.yml', lines(text));
    expect(problems).toHaveLength(3);
    expect(problems[2]).toMatch(/needs a version comment/);
  });
});

describe('triggerProblems', () => {
  it('bans pull_request_target and workflow_run and needs top-level permissions: {}', () => {
    expect(triggerProblems('x.yml', 'on:\n  pull_request_target:\npermissions: {}\n')).toHaveLength(
      1,
    );
    expect(triggerProblems('x.yml', 'on: [push, workflow_run]\npermissions: {}\n')).toHaveLength(1);
    expect(triggerProblems('x.yml', 'on: push\n')).toEqual([
      'x.yml: top-level permissions must be {} (spec 11.11)',
    ]);
  });
});

describe('checkoutProblems', () => {
  it('requires persist-credentials: false on every checkout', () => {
    expect(
      checkoutProblems(
        'x.yml',
        lines(`    steps:\n      - uses: actions/checkout@${SHA} # v7.0.1\n      - run: echo hi`),
      ),
    ).toHaveLength(1);
    expect(checkoutProblems('x.yml', lines(GOOD))).toEqual([]);
  });
});

describe('installProblems (S1)', () => {
  it('requires --ignore-scripts on installs and --no-install on npx, in run blocks only', () => {
    const text = [
      '      - run: npm ci',
      '      - run: |',
      '          npx wrangler deploy',
      '      - name: npm ci without flags in a name is fine',
    ].join('\n');
    expect(installProblems('x.yml', lines(text))).toHaveLength(2);
  });
});

describe('tokenProblems (S1)', () => {
  it('keeps CLOUDFLARE_API_TOKEN in the env of wrangler steps only', () => {
    const jobLevel = [
      'jobs:',
      '  deploy:',
      '    env:',
      '      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
      '    steps:',
      '      - run: npx --no-install wrangler deploy',
    ].join('\n');
    const stepLevel = [
      '    steps:',
      '      - env:',
      '          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
      '        run: npx --no-install wrangler versions upload',
    ].join('\n');
    const wrongStep = [
      '    steps:',
      '      - env:',
      '          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
      '        run: npm run build',
    ].join('\n');
    expect(tokenProblems('x.yml', lines(jobLevel))).toHaveLength(1);
    expect(tokenProblems('x.yml', lines(stepLevel))).toEqual([]);
    expect(tokenProblems('x.yml', lines(wrongStep))).toHaveLength(1);
  });
});

describe('backupProblems (S2)', () => {
  it('bans printing in backup.yml only', () => {
    const text = [
      '    env:',
      '      WRANGLER_LOG: debug',
      '    steps:',
      '      - run: |',
      '          set -x',
      '          echo "$URL"',
      '          cat export.json',
      '          printenv',
      '          curl -sSv https://example.com',
      '          zstd -q ledger.sql',
      '          echo "::add-mask::$URL"',
      '          echo "name=pitchkin-ledger-$DAY" >> "$GITHUB_OUTPUT"',
    ].join('\n');
    expect(backupProblems('.github/workflows/backup.yml', lines(text))).toHaveLength(6);
    expect(backupProblems('.github/workflows/deploy-staging.yml', lines(text))).toEqual([]);
  });
});

describe('ciTriggerProblems (spec 12.8, Review Focus 5)', () => {
  it('needs an unfiltered pull_request trigger with edited, no secrets and no environment', () => {
    expect(ciTriggerProblems('.github/workflows/ci.yml', GOOD)).toEqual([]);
    const filtered = GOOD.replace(
      '    types: [opened, synchronize, reopened, edited]',
      "    paths: ['src/**']",
    );
    expect(ciTriggerProblems('.github/workflows/ci.yml', filtered)).toHaveLength(2);
    const secret = `${GOOD}\n        env:\n          TOKEN: \${{ secrets.TOKEN }}\n    environment: staging`;
    expect(ciTriggerProblems('.github/workflows/ci.yml', secret)).toHaveLength(2);
    expect(ciTriggerProblems('.github/workflows/nightly.yml', secret)).toEqual([]);
  });
});
