import { checkProperty, unicodeTextArb } from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { normalizeText, type TextKind } from '../../src/text/normalize';

const kindArb: fc.Arbitrary<TextKind> = fc.constantFrom('line', 'multiline');
const BIDI = /[\u{202A}-\u{202E}\u{2066}-\u{2069}\u{200E}\u{200F}\u{61C}]/u;

/** Says whether a string holds a UTF-16 surrogate that is not half of a pair. */
function hasLoneSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/** Counts the zero-width non-joiners and joiners in a string. */
function joiners(text: string): number {
  return [...text].filter((char) => char === '\u{200C}' || char === '\u{200D}').length;
}

describe('name normalization (spec 7.11, M22)', () => {
  it('is idempotent over arbitrary Unicode', () => {
    checkProperty(
      fc.property(unicodeTextArb, kindArb, (text, kind) => {
        const once = normalizeText(text, kind);
        return normalizeText(once, kind) === once;
      }),
    );
  });

  it('never outputs bidi controls or unpaired surrogates', () => {
    checkProperty(
      fc.property(unicodeTextArb, kindArb, (text, kind) => {
        const out = normalizeText(text, kind);
        return !BIDI.test(out) && !hasLoneSurrogate(out);
      }),
    );
  });

  it('keeps every zero-width non-joiner and joiner', () => {
    checkProperty(
      fc.property(
        unicodeTextArb,
        kindArb,
        (text, kind) => joiners(normalizeText(text, kind)) === joiners(text),
      ),
    );
  });
});
