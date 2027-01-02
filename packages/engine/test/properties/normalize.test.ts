import { checkProperty, unicodeTextArb } from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { text as textSchema } from '../../src/schemas/common';
import { parseWith } from '../../src/schemas/issues';
import { normalizeText, utf8Length, type TextKind } from '../../src/text/normalize';

const kindArb: fc.Arbitrary<TextKind> = fc.constantFrom('line', 'multiline');
const BIDI = /[\u{202A}-\u{202E}\u{2066}-\u{2069}\u{200E}\u{200F}\u{61C}]/u;
/** A sample of the other characters that show nothing. */
const HIDDEN = /[\u{34F}\u{17B5}\u{AD}\u{1160}\u{2063}\u{2800}\u{3164}\u{1BCA0}\u{E0FFF}]/u;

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

  it('never outputs bidi controls, invisible characters or unpaired surrogates', () => {
    checkProperty(
      fc.property(unicodeTextArb, kindArb, (text, kind) => {
        const out = normalizeText(text, kind);
        return !BIDI.test(out) && !HIDDEN.test(out) && !hasLoneSurrogate(out);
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

  it('never accepts text of more bytes than its limit allows', () => {
    const longArb = fc
      .tuple(
        unicodeTextArb,
        fc.constantFrom('', '\u{200D}', '\u{301}'),
        fc.integer({ min: 1, max: 40 }),
      )
      .map(([part, glue, times]) => Array.from({ length: times }, () => part).join(glue));
    const joinedArb = fc
      .integer({ min: 0, max: 60 })
      .map((times) => `\u{1F468}${'\u{200D}\u{1F468}'.repeat(times)}`);
    checkProperty(
      fc.property(
        fc.oneof(longArb, joinedArb),
        kindArb,
        fc.integer({ min: 1, max: 8 }),
        (text, kind, limit) => {
          const result = parseWith(textSchema(kind, limit), text);
          return !result.ok || utf8Length(result.value) <= limit * (kind === 'line' ? 16 : 4);
        },
      ),
    );
  });
});
