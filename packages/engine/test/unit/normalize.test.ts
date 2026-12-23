import { NAMES } from '@pitchkin/testkit';
import { describe, expect, it, vi } from 'vitest';
import {
  graphemeCount,
  isBlank,
  LIMITS,
  MAX_GROUP_CURRENCIES,
  MAX_GROUP_SEATS,
  MAX_LINE_FEEDS,
  normalizeText,
  UNITS_PER_GRAPHEME,
} from '../../src/text/normalize';

const line = (text: string): string => normalizeText(text, 'line');
const multi = (text: string): string => normalizeText(text, 'multiline');
const ENGLAND = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';

describe('normalizeText (spec 7.11)', () => {
  it('trims names and collapses runs of spaces of any width', () => {
    expect(line('  Sam   Lee  ')).toBe('Sam Lee');
    expect(line('\u{A0}Sam\u{3000}\u{2002}Lee\u{A0}')).toBe('Sam Lee');
  });

  it('turns line breaks into spaces in one-line text and line feeds in notes', () => {
    expect(line('line\r\nbreak\nhere\rnow\u{2028}end')).toBe('line break here now end');
    expect(multi('line\r\nbreak\rhere\u{2028}x\u{2029}y')).toBe('line\nbreak\nhere\nx\ny');
  });

  it('reads tab, vertical tab and form feed as spaces and strips every other C0 and C1 control', () => {
    expect(line('Sam\tLee\u{B}Ana\u{C}Bo')).toBe('Sam Lee Ana Bo');
    expect(line('a\u{0}b\u{7}c\u{1F}d\u{7F}e\u{85}f\u{9F}g')).toBe('abcdefg');
  });

  it('strips bidi controls and the listed invisible characters, keeping ZWNJ and ZWJ', () => {
    expect(line('Sam\u{202E}Lee\u{2066}\u{2069}\u{200E}\u{200F}\u{61C}')).toBe('SamLee');
    expect(line('A\u{200B}B\u{2060}C\u{FEFF}D\u{180E}E')).toBe('ABCDE');
    expect(line('a\u{200C}b\u{200D}c')).toBe('a\u{200C}b\u{200D}c');
  });

  it('keeps tag characters only inside a flag sequence', () => {
    expect(line(`go ${ENGLAND}!`)).toBe(`go ${ENGLAND}!`);
    expect(line('x\u{E0041}y')).toBe('xy');
    expect(line('\u{1F3F4}\u{E0067}\u{E0062}z')).toBe('\u{1F3F4}z');
    expect(line('\u{1F3F4}\u{E007F}')).toBe('\u{1F3F4}');
    expect(line('x\u{E0001}y\u{E0000}z')).toBe('xyz');
  });

  it('drops unpaired surrogates', () => {
    expect(line(`${String.fromCharCode(0xd800)}abc${String.fromCharCode(0xdfff)}`)).toBe('abc');
    expect(line(`${String.fromCharCode(0xd83d)}x${String.fromCharCode(0xde00)}`)).toBe('x');
  });

  it('composes to NFC and keeps at most three combining marks in a row', () => {
    expect(line('e\u{301}')).toBe('\u{E9}');
    expect(line('a\u{20DD}\u{20DD}\u{20DD}\u{20DD}\u{20DD}')).toBe('a\u{20DD}\u{20DD}\u{20DD}');
    expect([...line('o\u{302}\u{303}\u{304}\u{305}\u{306}')]).toHaveLength(4);
  });

  it('never hands a long run of marks to NFC, which sorts a run in quadratic time', () => {
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      const out = line(`a${'\u{301}\u{316}'.repeat(50_000)}b`);
      const given = normalize.mock.contexts.map(String);
      expect(given).toHaveLength(1);
      expect(given[0]).toHaveLength(32);
      expect(out.endsWith('b')).toBe(true);
    } finally {
      normalize.mockRestore();
    }
  });

  it('does not let a joiner restart a run of marks', () => {
    expect(line('a\u{20DD}\u{20DD}\u{20DD}\u{200C}\u{20DD}\u{200D}\u{20DD}b\u{20DD}')).toBe(
      'a\u{20DD}\u{20DD}\u{20DD}\u{200C}\u{200D}b\u{20DD}',
    );
    expect(line(`x${'\u{301}\u{301}\u{301}\u{200C}'.repeat(500)}`)).toBe(
      `x\u{301}\u{301}\u{301}${'\u{200C}'.repeat(500)}`,
    );
  });

  it('knows text that shows nothing', () => {
    for (const blank of [
      '',
      '\u{200D}',
      '\u{200C}\u{200D}',
      '\u{3164}',
      '\u{AD}',
      '\u{FE0F}',
      '\u{34F}',
      '\u{2800}',
      '\u{115F}\u{1160}',
      '\u{301}',
      '\u{2063}',
    ]) {
      expect(
        isBlank(line(blank)),
        [...blank].map((char) => (char.codePointAt(0) as number).toString(16)).join(' '),
      ).toBe(true);
    }
    for (const name of NAMES) expect(isBlank(name), name).toBe(false);
    expect(isBlank('\u{1F33B}')).toBe(false);
    expect(isBlank('.')).toBe(false);
  });

  it('trims notes but keeps their inner spacing, and keeps at most 50 line feeds', () => {
    expect(multi('  keep  inner  spaces  ')).toBe('keep  inner  spaces');
    const many = multi(Array.from({ length: 60 }, () => 'a').join('\n'));
    expect(many.split('\n')).toHaveLength(MAX_LINE_FEEDS + 1);
    expect(many.endsWith('a a a a a a a a a a')).toBe(true);
  });

  it('leaves nothing of text made only of spaces and invisible characters', () => {
    expect(line('')).toBe('');
    expect(line(' \u{200B} \u{FEFF} ')).toBe('');
  });

  it('leaves every invented test name as it is', () => {
    for (const name of NAMES) expect(line(name), name).toBe(name);
  });
});

describe('graphemeCount and the limits (spec 7.11)', () => {
  it('counts user-perceived characters', () => {
    expect(graphemeCount('Sam')).toBe(3);
    expect(graphemeCount('e\u{301}x')).toBe(2);
    expect(graphemeCount('\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}')).toBe(1);
    expect(graphemeCount('\u{1F1FA}\u{1F1F8}')).toBe(1);
    expect(graphemeCount(ENGLAND)).toBe(1);
    expect(graphemeCount('')).toBe(0);
  });

  it('caps the seats and currencies of a group', () => {
    expect([MAX_GROUP_SEATS, MAX_GROUP_CURRENCIES]).toEqual([200, 20]);
  });

  it('allows 16 code units for each grapheme of a limit', () => {
    expect(UNITS_PER_GRAPHEME).toBe(16);
  });

  it('pins the limits of spec 7.11', () => {
    expect(LIMITS).toEqual({
      groupName: 60,
      seatName: 40,
      displayName: 40,
      contactName: 40,
      household: 30,
      description: 120,
      item: 80,
      note: 2000,
      comment: 1000,
      passkeyLabel: 40,
      merchant: 80,
    });
  });
});
