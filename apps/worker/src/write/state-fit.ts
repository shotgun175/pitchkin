import type {
  EntityKind,
  GroupState,
  Issue,
  OpRecord,
  RedactState,
  SeatState,
} from '@pitchkin/engine';

/** The name that stands in for one that was forgotten. The phone shows its own word for it. */
export const NEUTRAL_NAME = 'Former member';

type Fields = Readonly<Record<string, unknown>>;

/** An issue at each path whose test failed. */
const failed = (tests: Readonly<Record<string, boolean>>): Issue[] =>
  Object.entries(tests)
    .filter(([, holds]) => !holds)
    .map(([path]) => ({ path, code: 'invalid' }));

/** Says for each key whether it is as it was before; before the first state there was no key. */
function kept(state: Fields, before: unknown, keys: readonly string[]): Record<string, boolean> {
  const old = (before ?? {}) as Fields;
  return Object.fromEntries(keys.map((key) => [key, old[key] === state[key]]));
}

/** What a redaction may set and remove, by the kind of what it rewrites. */
const REDACTABLE: Partial<
  Record<EntityKind, { set: readonly string[]; unset: readonly string[] }>
> = {
  seat: { set: ['name', 'acct', 'hh'], unset: ['name', 'acct', 'hh'] },
  expense: { set: ['d', 'notes'], unset: ['d', 'notes'] },
  payment: { set: ['notes'], unset: ['notes'] },
  comment: { set: ['text'], unset: ['text'] },
};

/** What does not fit in a redaction. */
function redactionIssues({ ek, set = {}, unset = [] }: RedactState): Issue[] {
  const allowed = REDACTABLE[ek] ?? { set: [], unset: [] };
  const keys = Object.keys(set);
  return failed({
    set: keys.length + unset.length > 0 && keys.every((key) => allowed.set.includes(key)),
    unset: unset.every((key) => allowed.unset.includes(key)),
  });
}

/** What does not fit in the state of a seat. */
function seatIssues(
  op: Pick<OpRecord, 'kind' | 'entity_id'>,
  state: Fields,
  old: unknown,
): Issue[] {
  const { name, hh, acct, st, into } = state as SeatState;
  switch (op.kind) {
    case 'seat.add':
      return failed({ acct: acct === undefined, st: st === 'active', into: into === undefined });
    case 'seat.claim': {
      const free = old !== null && (old as SeatState).acct === undefined;
      return failed({ acct: acct !== undefined && free, st: st === 'active' });
    }
    case 'seat.unclaim':
      return failed({ acct: acct === undefined });
    case 'seat.remove':
      return failed({ st: st === 'removed', into: into === undefined });
    case 'seat.merge':
      return failed({ st: st === 'merged', into: into !== undefined && into !== op.entity_id });
    case 'seat.forget':
      return failed({
        name: name === NEUTRAL_NAME,
        hh: hh === undefined,
        ...kept(state, old, ['acct', 'st', 'into']),
      });
    default:
      return failed(kept(state, old, ['acct', 'st', 'into']));
  }
}

/** Says whether the weights of a default split make a split. */
function splits({ defSplit }: Pick<GroupState, 'defSplit'>): boolean {
  if (defSplit === undefined || defSplit.m === 'equal') return true;
  const sum = Object.values(defSplit.w).reduce((total, weight) => total + weight, 0);
  return defSplit.m === 'percent' ? sum === 10_000 : sum > 0;
}

/**
 * What does not fit between a state, the kind of op that writes it and the state before it; empty when
 * it fits. It runs on every op right before it is written, also on the Worker's own, and takes nothing
 * for granted that validation refuses.
 */
export function stateFit(
  op: Pick<OpRecord, 'kind' | 'entity_kind' | 'entity_id' | 'state'>,
  before: unknown,
): Issue[] {
  const state: Fields = op.state;
  if (op.kind === 'redact') return redactionIssues(state as RedactState);
  if (op.entity_kind === 'seat') return seatIssues(op, state, before);
  if (op.entity_kind === 'comment') return failed({ on: state['on'] !== op.entity_id });
  if (op.entity_kind !== 'group') return [];
  const goesBack = op.kind === 'undo' || op.kind === 'version.restore';
  return failed({
    defSplit: splits(state as GroupState),
    ...(goesBack ? kept(state, before, ['del', 'why']) : {}),
  });
}
