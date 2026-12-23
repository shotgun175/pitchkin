import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Manifest = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

const root = JSON.parse(readFileSync('package.json', 'utf8')) as Manifest;
const engine = JSON.parse(readFileSync('packages/engine/package.json', 'utf8')) as Manifest;
const dev = root.devDependencies ?? {};
const EXACT = /^\d+\.\d+\.\d+$/;

describe('the test stack (spec 15.1, 15.2)', () => {
  it('pins the Vitest family to one version, because their peers are exact', () => {
    const family = [
      'vitest',
      '@vitest/coverage-v8',
      '@vitest/browser',
      '@vitest/browser-playwright',
    ];
    expect(new Set(family.map((name) => dev[name])).size).toBe(1);
    expect(dev['vitest']).toMatch(/^4\.1\.\d+$/);
  });

  it('pins playwright to the version of @playwright/test, so one set of browsers serves both', () => {
    expect(dev['playwright']).toMatch(EXACT);
    expect(dev['playwright']).toBe(dev['@playwright/test']);
  });

  it('pins fast-check, the workerd plugin and the Workers types exactly', () => {
    for (const name of ['fast-check', '@cloudflare/vitest-plugin', '@cloudflare/workers-types']) {
      expect(dev[name], name).toMatch(EXACT);
    }
  });

  it('gives the engine valibot and uuid at run time and nothing else', () => {
    expect(Object.keys(engine.dependencies ?? {}).sort()).toEqual(['uuid', 'valibot']);
    for (const version of Object.values(engine.dependencies ?? {})) expect(version).toMatch(EXACT);
  });

  it('lets Dependabot group the new test tools with the rest of the test tooling', () => {
    const text = readFileSync('.github/dependabot.yml', 'utf8');
    const group = text.slice(text.indexOf('test-tooling:'), text.indexOf('lint:'));
    expect(group).toContain('- playwright\n');
    expect(group).toContain("- '@cloudflare/workers-types'\n");
  });
});
