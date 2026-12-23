import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logLine, report } from '../lib/cli.mjs';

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

describe('logLine', () => {
  it('keeps text on one line, with nothing GitHub reads as a workflow command', () => {
    const esc = String.fromCodePoint(0x1b);
    const separator = String.fromCodePoint(0x2028);
    expect(logLine('a\n::error::b\r\nc\rd')).toBe('a ::error::b c d');
    expect(logLine('  ::error::b')).toBe(': :error::b');
    expect(logLine('\n::add-mask::x')).toBe(': :add-mask::x');
    expect(logLine('a ##[error]b')).toBe('a # #[error]b');
    expect(logLine(`a${esc}[31mb${separator}c`)).toBe('a [31mb c');
    expect(logLine('packages/engine: std::move is fine')).toBe(
      'packages/engine: std::move is fine',
    );
  });
});

describe('report', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('prints every problem on one line', () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    report('demo', ['first\n::stop-commands::x']);
    expect(printed.mock.calls.flat()).toEqual([
      'demo: first ::stop-commands::x',
      'demo: 1 problem(s)',
    ]);
  });
});
