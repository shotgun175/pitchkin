import { describe, expect, it } from 'vitest';
import config from '../../vitest.config';

/** Reads the names of the inline projects. */
function projectNames(projects: readonly unknown[]): unknown[] {
  return projects.map((project) => (project as { test?: { name?: unknown } }).test?.name);
}

describe('vitest.config.ts', () => {
  it('keeps the projects later sub-plans build on, in order, then the three of plan 1c', () => {
    expect(projectNames(config.test?.projects ?? [])).toEqual([
      'scripts',
      'engine-node',
      'worker',
      'app-node',
      'engine-workerd',
      'engine-webkit',
      'db',
    ]);
  });

  it('refuses test.only in every project', () => {
    expect(config.test?.allowOnly).toBe(false);
  });

  it('gates coverage on the engine sources: 100% for money, splits and fold, 95% for the rest (spec 12.3)', () => {
    const coverage = config.test?.coverage as unknown as {
      include?: string[];
      thresholds?: Record<string, unknown>;
    };
    expect(coverage.include).toEqual(['packages/engine/src/**/*.ts']);
    expect(coverage.thresholds).toEqual({
      lines: 95,
      branches: 95,
      'packages/engine/src/money/**': { lines: 100, branches: 100 },
      'packages/engine/src/splits/**': { lines: 100, branches: 100 },
      'packages/engine/src/fold/**': { lines: 100, branches: 100 },
    });
  });

  it('gives each engine project its runtime and property runs (spec 12.2)', () => {
    const provided = (name: string): unknown =>
      (config.test?.projects ?? [])
        .map(
          (project) => (project as unknown as { test?: { name?: string; provide?: unknown } }).test,
        )
        .find((test) => test?.name === name)?.provide;
    expect(provided('engine-node')).toMatchObject({ runtime: 'node', fcRuns: 1000 });
    expect(provided('engine-workerd')).toMatchObject({ runtime: 'workerd', fcRuns: 100 });
    expect(provided('engine-webkit')).toMatchObject({ runtime: 'webkit', fcRuns: 100 });
  });

  it('runs engine-webkit in WebKit through Playwright, headless', () => {
    const webkit = (config.test?.projects ?? [])
      .map(
        (project) =>
          (project as unknown as { test?: { name?: string; browser?: Record<string, unknown> } })
            .test,
      )
      .find((test) => test?.name === 'engine-webkit');
    expect(webkit?.browser).toMatchObject({
      enabled: true,
      headless: true,
      instances: [{ browser: 'webkit' }],
    });
  });
});
