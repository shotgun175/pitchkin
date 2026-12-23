import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dashProblems } from '../dash-check.mjs';

const EM = String.fromCodePoint(0x2014);

describe('dashProblems', () => {
  it('reports dashes with file, line and column, and skips binary files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pitchkin dash '));
    try {
      writeFileSync(join(dir, 'ok.md'), 'plain text - with a hyphen\n');
      writeFileSync(join(dir, 'bad file.md'), `line one\nan ${EM} here\n`);
      writeFileSync(join(dir, 'logo.png'), Buffer.from(EM, 'utf8'));
      expect(dashProblems(dir, ['ok.md', 'bad file.md', 'logo.png'])).toEqual([
        'bad file.md:2:4: U+2014 EM DASH; use a comma, colon, period, parentheses or a plain hyphen',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
