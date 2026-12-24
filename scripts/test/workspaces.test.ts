import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Manifest = {
  name?: string;
  version?: string;
  private?: boolean;
  license?: string;
  type?: string;
  sideEffects?: boolean;
  exports?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

/** Reads a workspace's package.json. */
function manifest(folder: string): Manifest {
  return JSON.parse(readFileSync(`${folder}/package.json`, 'utf8')) as Manifest;
}

describe('workspace manifests (spec 13.3, 15.2)', () => {
  it('exports the engine source to the phone and the Worker', () => {
    expect(manifest('packages/engine')).toMatchObject({
      sideEffects: false,
      exports: { '.': './src/index.ts' },
    });
  });

  it('keeps the test kit a private MIT workspace that depends only on the engine', () => {
    const kit = manifest('packages/testkit');
    expect(kit).toMatchObject({
      name: '@pitchkin/testkit',
      version: '0.0.0',
      private: true,
      license: 'MIT',
      type: 'module',
      sideEffects: false,
      exports: { '.': './src/index.ts' },
    });
    expect(kit.dependencies).toEqual({ '@pitchkin/engine': '0.0.0' });
    expect(kit.devDependencies).toBeUndefined();
  });

  it.each(['packages/engine', 'packages/db', 'apps/worker'])(
    'types the sources of %s apart from its tests, without the test plugin',
    (folder) => {
      type Project = { include?: string[]; compilerOptions?: { types?: string[] } };
      const project = (path: string): Project => JSON.parse(readFileSync(path, 'utf8')) as Project;
      const sources = project(`${folder}/tsconfig.json`);
      expect((sources.include ?? []).filter((path) => !path.endsWith('.d.ts'))).toEqual([
        'src/**/*.ts',
      ]);
      expect(sources.compilerOptions?.types ?? []).not.toContain('@cloudflare/vitest-plugin/types');
      expect(project(`${folder}/test/tsconfig.json`).include).toContain('**/*.ts');
      expect(readFileSync('tsconfig.json', 'utf8')).toContain(`"./${folder}/test"`);
    },
  );

  it('writes the types of the Worker bindings before every type check, because git ignores them', () => {
    const scripts = (
      JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    ).scripts;
    expect(scripts['types:worker']).toBe(
      'wrangler types apps/worker/worker-configuration.d.ts --include-runtime=false',
    );
    expect(scripts['typecheck']).toMatch(/^npm run types:worker && tsc -b && /);
  });

  it('writes the types of SvelteKit before every type check and lint, because git ignores them', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['sync:app']).toBe('npm run sync --workspace apps/web');
    expect(scripts['typecheck']).toMatch(
      / && npm run sync:app && npm run typecheck --workspace apps\/web$/,
    );
    expect(scripts['lint']).toMatch(/^npm run sync:app && eslint /);
  });

  it('types the sync without the names of the page, although the app has them', () => {
    const lib = JSON.parse(readFileSync('apps/web/tsconfig.lib.json', 'utf8')) as {
      include: string[];
      compilerOptions: { lib: string[]; types: string[]; composite: boolean };
    };
    expect(lib.compilerOptions).toMatchObject({ composite: true, lib: ['es2023'], types: [] });
    expect(lib.include).toContain('src/lib/sync/**/*.ts');
    // The app's own config emits nothing, so tsc -b stops at any reference to it.
    for (const [path, reference] of [
      ['tsconfig.json', './apps/web/tsconfig.lib.json'],
      ['apps/web/test/tsconfig.json', '../tsconfig.lib.json'],
      ['packages/testkit/sync-sim/tsconfig.json', '../../../apps/web/tsconfig.lib.json'],
    ] as const)
      expect(readFileSync(path, 'utf8'), path).toContain(`{ "path": "${reference}" }`);
  });

  it('keeps the db workspace private, MIT and free of run-time dependencies', () => {
    const db = manifest('packages/db');
    expect(db).toMatchObject({
      name: '@pitchkin/db',
      version: '0.0.0',
      private: true,
      license: 'MIT',
      type: 'module',
      sideEffects: false,
      exports: { '.': './src/index.ts' },
    });
    expect(db.dependencies).toBeUndefined();
  });
});
