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
/** Timeouts in minutes: the spec's, and 2, 2 and 5 where plan 1b settles 18.6. */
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
});
