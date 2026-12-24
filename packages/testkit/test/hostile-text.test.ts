import { normalizeText } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { HOSTILE_TEXT } from '../src';

describe('HOSTILE_TEXT', () => {
  it.each(HOSTILE_TEXT)('says what is left of $what', ({ text, line }) => {
    const left = normalizeText(text, 'line');
    if (line !== null) expect(left).toBe(line);
    // Joiners stay in a text, but show nothing.
    else expect(left).toMatch(/^[\u{200C}\u{200D}]*$/u);
  });
});
