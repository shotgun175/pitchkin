import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundleOf, bundleProblems, codeIn, lacksBuild, sizesOf } from '../bundle-check.mjs';
import { ownRoot } from '../lib/git.mjs';

const BUDGETS = { workerUpload: 2_000, workerGzip: 1_000 };
const SIZES = { workerUpload: 2_000, workerGzip: 1_000 };

describe('bundle-check', () => {
  it('reads the sizes that wrangler prints', () => {
    const printed =
      'a line\nTotal Upload: 1186.59 KiB / gzip: 257.29 KiB\nYour Worker has access\n';
    expect(sizesOf(printed)).toEqual({ workerUpload: 1_215_069, workerGzip: 263_465 });
    expect(() => sizesOf('Total Upload: big')).toThrow('wrangler printed no total size');
  });

  it('passes a bundle at its budgets, and names each one that it is above', () => {
    expect(bundleProblems(SIZES, BUDGETS, 'x')).toEqual([]);
    expect(bundleProblems({ workerUpload: 2_001, workerGzip: 1_500 }, BUDGETS, 'x')).toEqual([
      'workerUpload is 2001 bytes, 1 above its budget of 2000 in size-budgets.json',
      'workerGzip is 1500 bytes, 500 above its budget of 1000 in size-budgets.json',
    ]);
  });

  it('refuses a budget that is missing or no number, and a bundle without code', () => {
    expect(bundleProblems(SIZES, { workerUpload: '2000' }, '')).toEqual([
      'size-budgets.json: workerUpload is not a number of bytes',
      'size-budgets.json: workerGzip is not a number of bytes',
      'the bundle is empty',
    ]);
  });

  it('refuses budgets that have no such size', () => {
    expect(bundleProblems(SIZES, { workerUpload: 2_000 }, 'x')).toEqual([
      'size-budgets.json: workerGzip is not a number of bytes',
    ]);
  });

  it('says what to run first when the app is not built, which the upload brings along', () => {
    const seen: string[] = [];
    const look = (path: string): boolean => (seen.push(path.replaceAll('\\', '/')), false);
    expect(lacksBuild('/repo', look)).toBe('Run npm run build first.');
    expect(seen).toEqual(['/repo/apps/web/build/index.html']);
    expect(lacksBuild('/repo', () => true)).toBeNull();
  });

  it('reads every file of a bundle that is code', () => {
    const folder = mkdtempSync(join(tmpdir(), 'pitchkin-bundle-'));
    try {
      writeFileSync(join(folder, 'a.js'), 'first');
      writeFileSync(join(folder, 'b.mjs'), 'demo-pitchkin');
      writeFileSync(join(folder, 'b.mjs.map'), 'a map');
      expect(codeIn(folder)).toBe('first\ndemo-pitchkin');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('finds what a build for tests or for this computer holds, in a real one', async () => {
    const { sizes, code } = await bundleOf('test');
    expect(sizes.workerUpload).toBeGreaterThan(500_000);
    expect(bundleProblems(SIZES, BUDGETS, code)).toEqual([
      'the bundle holds the parts that tests put in',
      'the bundle holds the sign-in emulator',
    ]);
    expect(bundleProblems(SIZES, BUDGETS, '"demo-pitchkin"')).toEqual([
      'the bundle holds the project of the sign-in emulator',
    ]);
    for (const name of ['__TEST_HOOKS__', '__DEV_AUTH_EMULATOR__'])
      expect(bundleProblems(SIZES, BUDGETS, `if (${name}) f();`)).toHaveLength(1);
  });

  it('has a budget for the free plan of Cloudflare, which takes 3 MiB after gzip', () => {
    const text = readFileSync(join(ownRoot(), 'size-budgets.json'), 'utf8');
    const { $comment, workerUpload, workerGzip } = JSON.parse(text) as Record<string, unknown>;
    expect($comment).toContain('A budget rises only in a pull request that says why.');
    expect(workerGzip).toBeLessThan(3 * 1_024 * 1_024);
    expect(workerUpload).toBeGreaterThan(workerGzip as number);
  });
});
