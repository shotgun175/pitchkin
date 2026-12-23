import { describe, expect, it } from 'vitest';
import { findAttribution, findDashes, isText, nonPersonCoAuthors } from '../lib/text.mjs';

const EM = String.fromCodePoint(0x2014);
const EN = String.fromCodePoint(0x2013);
/** Built at run time so this file passes the check it tests. */
const ENTITIES = ['mdash', '#8211', '#x2014'].map((name) => `&${name};`);

describe('findDashes', () => {
  it('finds em and en dashes with line and column', () => {
    expect(findDashes(`plain - hyphen\nan ${EM} em\nrange 1${EN}2`)).toEqual([
      { line: 2, column: 4, what: 'U+2014 EM DASH' },
      { line: 3, column: 8, what: 'U+2013 EN DASH' },
    ]);
  });

  it('finds lookalikes and HTML entities in reading order', () => {
    const text = `a${String.fromCodePoint(0x2015)}b ${ENTITIES.join(' ')}`;
    expect(findDashes(text).map((hit) => hit.what)).toEqual([
      'U+2015 HORIZONTAL BAR',
      ...ENTITIES.map((entity) => `HTML entity ${entity}`),
    ]);
  });

  it('counts columns in code points', () => {
    expect(findDashes(`${String.fromCodePoint(0x1f600)}${EM}`)).toEqual([
      { line: 1, column: 2, what: 'U+2014 EM DASH' },
    ]);
  });

  it('leaves plain hyphens and escape sequences alone', () => {
    expect(findDashes('a - b, x-y, \\u2014 written as an escape')).toEqual([]);
  });
});

describe('findAttribution', () => {
  it('finds the attribution the house rules ban', () => {
    expect(findAttribution('Claude-Session: https://claude.ai/code/session_123')).toHaveLength(2);
    expect(findAttribution('Co-Authored-By: Claude <noreply@anthropic.com>')).toHaveLength(2);
    expect(findAttribution('Generated with [Claude Code](https://claude.com)')).toHaveLength(1);
  });

  it('passes ordinary text', () => {
    expect(
      findAttribution(
        'Split a bill by shares\n\nSigned-off-by: Test Person <test.person@example.com>',
      ),
    ).toEqual([]);
  });
});

describe('nonPersonCoAuthors', () => {
  it('flags tools and bots and keeps people', () => {
    const message = [
      'fix: round once per seat',
      '',
      'Co-authored-by: Ana Silva <ana.silva@example.com>',
      'Co-authored-by: Copilot <copilot@example.com>',
      'Co-authored-by: helper[bot] <helper@example.com>',
    ].join('\n');
    expect(nonPersonCoAuthors(message)).toEqual([
      'Co-authored-by: Copilot <copilot@example.com>',
      'Co-authored-by: helper[bot] <helper@example.com>',
    ]);
  });
});

describe('isText', () => {
  it('treats declared binary types and NUL bytes as binary', () => {
    expect(isText('logo.png', new Uint8Array([0x41]))).toBe(false);
    expect(isText('notes.md', new Uint8Array([0x41, 0x00, 0x42]))).toBe(false);
    expect(isText('.githooks/prepare-commit-msg', new TextEncoder().encode('#!/bin/sh\n'))).toBe(
      true,
    );
  });
});
