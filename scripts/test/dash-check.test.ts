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

describe('dashProblems on text that is not UTF-8', () => {
  it('reports it, since a Windows-1252 dash is not found by decoding it as UTF-8', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pitchkin dash '));
    try {
      writeFileSync(join(dir, 'old.md'), Buffer.from([0x61, 0x97, 0x62]));
      expect(dashProblems(dir, ['old.md'])).toEqual([
        'old.md: not valid UTF-8, so dashes cannot be checked; save it as UTF-8',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
