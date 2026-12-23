import {
  computeOwed,
  currencyExponent,
  ENGINE_VERSION,
  type ExpenseState,
  type Split,
} from '@pitchkin/engine';

/** What a test bill needs; the rest of its state gets plain defaults. */
export type BillInput = {
  readonly tot: number;
  readonly split: Split;
  readonly pay: readonly { readonly s: string; readonly a: number }[];
  readonly cur?: string;
  readonly d?: string;
};

/** Builds a valid expense state with owed amounts from the engine; throws for inputs the skeleton cannot compute. */
export function billState(entityId: string, input: BillInput): ExpenseState {
  const cur = input.cur ?? 'USD';
  const exp = currencyExponent(cur);
  if (exp === null) throw new Error('billState: unknown currency');
  const owed = computeOwed(input.split, input.tot, entityId);
  if (!owed.ok) throw new Error(`billState: ${owed.issues.map((issue) => issue.code).join(', ')}`);
  return {
    d: input.d ?? 'Shared bill',
    date: '2026-10-15',
    cat: 'other.general',
    cur,
    exp,
    tot: input.tot,
    ref: 0,
    pay: input.pay.map((payer) => ({ s: payer.s, a: payer.a })),
    split: input.split,
    owed: { ...owed.owed },
    eng: ENGINE_VERSION,
  };
}
