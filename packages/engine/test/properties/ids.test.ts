import { checkProperty, entityIdArb } from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deriveId } from '../../src/ids';
import { UUID } from '../../src/schemas/common';

describe('derived ids (spec 7.1, M18)', () => {
  it('are canonical UUIDv5 ids that never collide across parents or names', () => {
    checkProperty(
      fc.property(entityIdArb, entityIdArb, fc.string(), fc.string(), (a, b, x, y) => {
        expect(deriveId(a, x)).toMatch(UUID);
        if (a !== b) expect(deriveId(a, x)).not.toBe(deriveId(b, x));
        if (x !== y) expect(deriveId(a, x)).not.toBe(deriveId(a, y));
      }),
    );
  });
});
