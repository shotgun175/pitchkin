import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { e2eBuilds } from '../e2e-builds.mjs';

let root = '';
/** What a stand-in for the build was asked for. */
let asked: string[] = [];
const FOLDERS = ['build-e2e', 'build-e2e-b', 'build-e2e-kill'];
const file = (folder: string): string => join(root, 'apps', 'web', folder, 'index.html');
const held = (): (string | null)[] =>
  FOLDERS.map((folder) => (existsSync(file(folder)) ? readFileSync(file(folder), 'utf8') : null));
/** Builds what it was asked for as a file that says so, unless it is told to fail at that. */
const build =
  (failing = '') =>
  async (argv: string[]): Promise<number> => {
    const words = argv.join(' ');
    asked.push(words);
    if (words === failing) return 3;
    rmSync(join(file('build-e2e'), '..'), { recursive: true, force: true });
    mkdirSync(join(file('build-e2e'), '..'), { recursive: true });
    writeFileSync(file('build-e2e'), words);
    return 0;
  };
const [A, B, KILL] = [
  '--env e2e --build-id e2e-a',
  '--env e2e --build-id e2e-b',
  '--env e2e --build-id e2e-kill --kill-switch',
];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pitchkin builds '));
  asked = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('puts each build into its folder, and the one that the stack serves comes last', async () => {
  expect(await e2eBuilds({ root, build: build() })).toBe(0);
  expect(held()).toEqual([A, B, KILL]);
  expect(asked.at(-1)).toBe(A);
});

it('stops at a build that fails, and leaves no older one behind', async () => {
  await e2eBuilds({ root, build: build() });
  expect(await e2eBuilds({ root, build: build(B) })).toBe(3);
  expect(asked).not.toHaveLength(6);
  expect(held().slice(1)).toEqual([null, KILL]);
  expect(held()[0]).not.toBe(A);
});
