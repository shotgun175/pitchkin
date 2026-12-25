import type { EntityKind, ExpenseState, GroupState, PaymentState, Split } from '@pitchkin/engine';

/** The seats a split names. */
function seatsOfSplit({ m, in: input }: Split): string[] {
  if (m === 'equal') return input.seats;
  if (m === 'adjust') return [...input.seats, ...Object.keys(input.adj)];
  return m === 'items' ? [] : Object.keys(input);
}

/** Every seat a valid state names, each once: who pays, who owes and who a split or a claim is about. */
export function seatsIn(entityKind: EntityKind, state: unknown): string[] {
  if (entityKind === 'expense') {
    const { pay, split, owed, items } = state as ExpenseState;
    const claims = (items?.lines ?? []).flatMap((line) => Object.keys(line.claims));
    const payers = pay.map(({ s }) => s);
    return [...new Set([...payers, ...seatsOfSplit(split), ...Object.keys(owed), ...claims])];
  }
  if (entityKind === 'payment') {
    const { from, to } = state as PaymentState;
    return [from, to];
  }
  if (entityKind === 'group') return Object.keys((state as GroupState).defSplit?.w ?? {});
  return [];
}
