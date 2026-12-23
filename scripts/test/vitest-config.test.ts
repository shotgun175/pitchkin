import { describe, expect, it } from 'vitest';
import config from '../../vitest.config';

/** Reads the names of the inline projects. */
function projectNames(projects: readonly unknown[]): unknown[] {
  return projects.map((project) => (project as { test?: { name?: unknown } }).test?.name);
}

describe('vitest.config.ts', () => {
  it('starts with the projects later sub-plans build on, in order', () => {
    expect(projectNames(config.test?.projects ?? []).slice(0, 4)).toEqual([
      'scripts',
      'engine-node',
      'worker',
      'app-node',
    ]);
  });

  it('refuses test.only in every project', () => {
    expect(config.test?.allowOnly).toBe(false);
  });
});
