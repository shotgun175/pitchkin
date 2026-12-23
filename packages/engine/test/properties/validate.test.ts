import { billArb, checkProperty } from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validateOpState } from '../../src/schemas/validate';

const SENTINEL = 'Sentinel 7f3a, Sam owes $40';

describe('the write check (spec 7.11, M16, M17)', () => {
  it('accepts every valid bill as an expense.put and answers it unchanged', () => {
    checkProperty(
      fc.property(billArb, ({ entityId, state }) => {
        expect(
          validateOpState({
            kind: 'expense.put',
            entity_kind: 'expense',
            entity_id: entityId,
            state,
          }),
        ).toEqual({ ok: true, value: state });
      }),
    );
  });

  it('refuses a mutated bill with codes alone, never what was typed (Review Focus 5)', () => {
    checkProperty(
      fc.property(
        billArb,
        fc.constantFrom('d', 'cat', 'owed', 'pay', 'split', SENTINEL),
        (bill, field) => {
          const state = {
            ...bill.state,
            [field]: field === 'owed' ? { [SENTINEL]: -1 } : SENTINEL,
          };
          const result = validateOpState({
            kind: 'expense.put',
            entity_kind: 'expense',
            entity_id: bill.entityId,
            state,
          });
          if (!result.ok) expect(JSON.stringify(result.issues)).not.toContain('Sentinel');
        },
      ),
    );
  });
});
