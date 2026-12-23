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
