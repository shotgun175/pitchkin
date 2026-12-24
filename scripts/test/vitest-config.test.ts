import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../../vitest.config';

/** Reads the names of the inline projects. */
function projectNames(projects: readonly unknown[]): unknown[] {
  return projects.map((project) => (project as { test?: { name?: unknown } }).test?.name);
}

/** Loads the config again and returns what engine-node is given, with a variable set. */
async function providedWith(name: string, value: string): Promise<unknown> {
  vi.stubEnv(name, value);
  vi.resetModules();
  const fresh = (await import('../../vitest.config')).default;
  return (fresh.test?.projects ?? [])
    .map((project) => (project as { test?: { name?: string; provide?: unknown } }).test)
    .find((test) => test?.name === 'engine-node')?.provide;
}
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('vitest.config.ts', () => {
  it.each([
    ['PITCHKIN_FC_RUNS', 'abc'],
    ['PITCHKIN_FC_RUNS', '0'],
    ['PITCHKIN_FC_RUNS', '-5'],
    ['PITCHKIN_FC_RUNS', '10x'],
    ['PITCHKIN_FC_RUNS', '1e3'],
    ['PITCHKIN_FC_SEED', 'abc'],
    ['PITCHKIN_FC_SEED', '1.5'],
  ])('refuses %s=%s, with which the property tests would not run as asked', async (name, value) => {
    await expect(providedWith(name, value)).rejects.toThrow(new RegExp(`${name}.*whole number`));
  });

  it('takes whole numbers for the property runs and the seed, and the fallback for an empty value', async () => {
    expect(await providedWith('PITCHKIN_FC_RUNS', '10000')).toMatchObject({ fcRuns: 10_000 });
    expect(await providedWith('PITCHKIN_FC_SEED', '0')).toMatchObject({ fcSeed: 0 });
    expect(await providedWith('PITCHKIN_FC_RUNS', '')).toMatchObject({ fcRuns: 1_000 });
  });

  it('keeps every project, in order, because CI and later work name them', () => {
    expect(projectNames(config.test?.projects ?? [])).toEqual([
      'scripts',
      'engine-node',
      'worker',
      'app-node',
      'engine-workerd',
      'engine-webkit',
      'db',
      'app-browser',
    ]);
  });

  it('refuses test.only in every project', () => {
    expect(config.test?.allowOnly).toBe(false);
  });

  // Functions and statements go beyond spec 12.3: a one-line function that no test calls counts as a
  // covered line and has no branch.
  it('gates coverage on the engine sources: 100% for money, splits and fold, 95% for the rest (spec 12.3)', () => {
    const coverage = config.test?.coverage as unknown as {
      include?: string[];
      thresholds?: Record<string, unknown>;
    };
    expect(coverage.include).toEqual(['packages/engine/src/**/*.ts']);
    const all = (percent: number): Record<string, number> => ({
      lines: percent,
      branches: percent,
      functions: percent,
      statements: percent,
    });
    expect(coverage.thresholds).toEqual({
      ...all(95),
      'packages/engine/src/money/**': all(100),
      'packages/engine/src/splits/**': all(100),
      'packages/engine/src/fold/**': all(100),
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

  it('runs app-browser in both engines of the phones, headless', () => {
    const app = (config.test?.projects ?? []).at(-1) as unknown as {
      test?: { name?: string; browser?: Record<string, unknown> };
    };
    expect(app.test?.name).toBe('app-browser');
    expect(app.test?.browser).toMatchObject({
      enabled: true,
      headless: true,
      instances: [{ browser: 'chromium' }, { browser: 'webkit' }],
    });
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
