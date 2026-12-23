import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('isMain', () => {
  it('is true for a script run through a junction or symlink', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pitchkin link '));
    try {
      const real = join(dir, 'real folder');
      mkdirSync(real);
      const cli = pathToFileURL(resolve('scripts/lib/cli.mjs')).href;
      writeFileSync(
        join(real, 'probe.mjs'),
        `import { isMain } from '${cli}';\nprocess.stdout.write(String(isMain(import.meta.url)));\n`,
      );
      // A junction needs no rights on Windows; elsewhere the type is ignored.
      symlinkSync(real, join(dir, 'link'), 'junction');
      const run = (folder: string): string =>
        execFileSync(process.execPath, [join(dir, folder, 'probe.mjs')], { encoding: 'utf8' });
      expect(run('real folder')).toBe('true');
      expect(run('link')).toBe('true');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
