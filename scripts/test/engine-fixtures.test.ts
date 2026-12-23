import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const ENGINE_TEST = join(import.meta.dirname, '..', '..', 'packages', 'engine', 'test');

/** Every .json file under a folder, as sorted paths relative to it with forward slashes. */
function jsonFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

/** The paths an index file names in static JSON imports, sorted. */
function imported(index: string): string[] {
  return [...readFileSync(index, 'utf8').matchAll(/from '\.\/([^']+\.json)'/g)]
    .map((match) => match[1] as string)
    .sort();
}

describe('upcast fixtures (spec 12.3)', () => {
  const folder = join(ENGINE_TEST, 'upcast');

  it('lists every frozen file in fixtures.ts, so none goes untested', () => {
    expect(imported(join(folder, 'fixtures.ts'))).toEqual(jsonFiles(folder));
  });

  it('names each frozen op after its kind, in the folder of its schema version', () => {
    for (const path of jsonFiles(folder).filter((name) => /^v\d+\//.test(name))) {
      const op = JSON.parse(readFileSync(join(folder, path), 'utf8')) as {
        kind: string;
        schema_v: number;
      };
      expect(`v${op.schema_v}/${op.kind}.json`).toBe(path);
    }
  });
});

describe('golden cases (spec 12.3)', () => {
  const folder = join(ENGINE_TEST, 'golden', 'cases');
  const featuresFile = join(import.meta.dirname, '..', '..', 'tests', 'parity', 'features.json');
  const features = (
    JSON.parse(readFileSync(featuresFile, 'utf8')) as {
      features: { id: string; layer: string; name: string }[];
    }
  ).features;

  it('lists every case in cases/index.ts, so none goes untested', () => {
    expect(imported(join(folder, 'index.ts'))).toEqual(jsonFiles(folder));
  });

  it('gives every case a known feature id, its hand arithmetic, steps and the results it expects', () => {
    const ids = new Set(features.map((feature) => feature.id));
    for (const path of jsonFiles(folder)) {
      const golden = JSON.parse(readFileSync(join(folder, path), 'utf8')) as {
        feature: string;
        why: string;
        steps: { do: string }[];
      };
      expect(Object.keys(golden).sort(), path).toEqual([
        'balances',
        'effects',
        'feature',
        'owed',
        'seats',
        'steps',
        'why',
      ]);
      expect(ids.has(golden.feature), path).toBe(true);
      expect(golden.why.length, path).toBeGreaterThanOrEqual(80);
      for (const step of golden.steps) expect(['put', 'delete', 'undo'], path).toContain(step.do);
    }
  });

  it('keeps feature ids unique, each with a layer and a name in Pitchkin words', () => {
    expect(new Set(features.map((feature) => feature.id)).size).toBe(features.length);
    for (const feature of features) {
      expect(feature.id).toMatch(/^[a-z]+(\.[a-z_]+)+$/);
      expect(['engine', 'worker', 'sync', 'app', 'e2e']).toContain(feature.layer);
      expect(feature.name.length).toBeGreaterThan(0);
    }
  });
});
