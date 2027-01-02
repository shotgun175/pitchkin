import { describe, expect, it } from 'vitest';
import config from '../../vitest.config';
import { partOf } from '../lib/parts.mjs';

const files = [900, 40, 300, 290, 30, 20, 10, 500].map((size, n) => ({ name: `${n}.ts`, size }));

describe('partOf, which splits a suite for the jobs on GitHub', () => {
  it('gives each file to exactly one part, whatever order the files come in', () => {
    for (let count = 1; count <= 10; count += 1) {
      const parts = Array.from({ length: count }, (_, n) => partOf(files, n + 1, count));
      expect(parts.flat().toSorted((a, b) => (a.name < b.name ? -1 : 1))).toEqual(files);
      for (const [n, part] of parts.entries()) {
        expect(partOf(files.toReversed(), n + 1, count)).toEqual(part);
      }
    }
  });

  it('makes the parts about equal in size', () => {
    const sizes = [1, 2, 3].map((n) =>
      partOf(files, n, 3).reduce((sum, { size }) => sum + size, 0),
    );
    expect(sizes).toEqual([900, 600, 590]);
  });

  it('tells two files of one size apart by their names', () => {
    const same = ['b', 'a', 'c'].map((name) => ({ name, size: 1 }));
    expect([1, 2, 3].map((n) => partOf(same, n, 3).map(({ name }) => name))).toEqual([
      ['a'],
      ['b'],
      ['c'],
    ]);
  });

  it('refuses a part that is not there', () => {
    for (const [index, count] of [
      [0, 2],
      [3, 2],
      [1.5, 2],
      [1, 0],
    ] as const)
      expect(() => partOf(files, index, count)).toThrow(`there is no part ${index} of ${count}`);
  });

  it('is what --shard uses', async () => {
    const Sequencer = config.test?.sequence?.sequencer;
    if (Sequencer === undefined) throw new Error('vitest.config.ts names no sequencer');
    const root = process.cwd().replaceAll('\\', '/');
    const spec = (name: string): unknown => ({
      moduleId: `${root}/scripts/test/${name}.test.ts`,
      project: { name: 'scripts' },
    });
    // ci-ok.test.ts and parts.test.ts together are smaller than ci-workflow.test.ts.
    const all = ['parts', 'ci-workflow', 'ci-ok'].map(spec);
    const part = async (index: number): Promise<unknown[]> => {
      const context = { config: { root, shard: { index, count: 2 } } };
      return new Sequencer(context as never).shard(all as never);
    };
    expect(await part(1)).toEqual([all[1]]);
    expect(new Set(await part(2))).toEqual(new Set([all[0], all[2]]));
    // The same file in two browsers is two, in whatever order each job finds them.
    const twice = ['webkit', 'chromium'].map((name) => ({
      ...(spec('parts') as object),
      project: { name },
    }));
    const context = { config: { root, shard: { index: 1, count: 2 } } };
    for (const specs of [twice, twice.toReversed()])
      expect(await new Sequencer(context as never).shard(specs as never)).toEqual([twice[1]]);
  });
});
