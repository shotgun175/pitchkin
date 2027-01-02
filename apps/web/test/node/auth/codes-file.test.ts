import { parseWith, RecoverySchema } from '@pitchkin/engine';
import { describe, expect, it, vi } from 'vitest';

// Node knows no runes, and nothing here changes the language.
vi.hoisted(() => {
  const plain = <T>(value: T): T => value;
  vi.stubGlobal('$state', Object.assign(plain, { raw: plain }));
});
const { CODES_FILE, codesText } = await import('../../../src/lib/auth/codes-file');

const CODES = Array.from({ length: 10 }, (_, i) => `ABCD-EFGH-JKMN-PQR${i}`);
const ORIGIN = 'https://pitchkin.example';
const NOON = new Date(2026, 11, 25, 12).getTime();

describe('what the person keeps of their codes', () => {
  it('says what it is for, whose it is, where it works and when it was made', () => {
    expect(codesText('Ana', CODES, ORIGIN, NOON).split('\n')).toEqual([
      'Pitchkin recovery codes for Ana',
      ORIGIN,
      'Made on December 25, 2026',
      '',
      ...CODES,
      '',
      'Each code works once. On the sign-in screen, tap "Use a recovery code" and type one.',
      '',
    ]);
  });

  it('has each code on a line of its own, as the field for one takes it', () => {
    const lines = codesText('Ana', CODES, ORIGIN, NOON).split('\n');
    for (const code of CODES) {
      expect(lines).toContain(code);
      expect(parseWith(RecoverySchema.entries.code, code)).toMatchObject({ ok: true, value: code });
    }
  });

  it('lets a name neither turn the words beside it nor begin a line of its own', () => {
    const [first, second] = codesText('A\u202Ena\u2069', CODES, ORIGIN, NOON).split('\n');
    expect(first).toBe('Pitchkin recovery codes for Ana');
    expect(second).toBe(ORIGIN);
  });

  it('has a file name that says what it is, and not whose', () => {
    expect(CODES_FILE).toBe('pitchkin-recovery-codes.txt');
  });
});
