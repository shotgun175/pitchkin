// The changes that the screens of a group make.
import {
  newEntityId,
  newShortId,
  normalizeText,
  type Clock,
  type GroupState,
  type PhoneOp,
  type Rng,
} from '@pitchkin/engine';
import type { GroupView } from '../sync';

/** What a group is for. */
export type GroupKind = GroupState['t'];

/** Makes the secret of a group's link: 128 random bits as 22 characters of base64url. */
export const newLinkSecret = (rng: Rng): string =>
  btoa(String.fromCharCode(...rng.fill(new Uint8Array(16))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

export const base = (g: string, clock: Clock, rng: Rng): { id: string; g: string; at: number } => ({
  id: newEntityId(clock, rng),
  g,
  at: clock.now(),
});

/**
 * Makes the op of a new group with its first person.
 *
 * @param i Its name, what it is for, its currency, and the name of whoever makes it.
 */
export function createGroupOp(
  i: { name: string; type: GroupKind; cur: string; me: string },
  clock: Clock,
  rng: Rng,
): PhoneOp {
  const s: GroupState = { name: normalizeText(i.name, 'line'), t: i.type, cur: i.cur, simp: 0 };
  return {
    ...base(newEntityId(clock, rng), clock, rng),
    k: 'group.create',
    s,
    create: {
      kind: 'group',
      seat: { id: newShortId(rng), name: i.me },
      link: newLinkSecret(rng),
    },
  };
}

/** Makes the op of a new person in a group. */
export function addSeatOp(g: string, name: string, clock: Clock, rng: Rng): PhoneOp {
  return {
    ...base(g, clock, rng),
    k: 'seat.add',
    e: newShortId(rng),
    s: { name: normalizeText(name, 'line'), st: 'active' },
  };
}

/** The state of a group that a change of its settings is made on. */
export type Base = { rev: number; epoch: number | null };

/**
 * Reads it from one view; null while no settings are stored. The numbers of `member` would be wrong: they
 * move before the rows do, and a change on them would go over what this phone has not shown yet.
 */
export const groupBase = ({ rev, epoch }: GroupView): Base | null =>
  rev === null ? null : { rev, epoch };

const on = ({ rev, epoch }: Base): { b: number; ep?: number } => ({
  b: rev,
  ...(epoch === null ? {} : { ep: epoch }),
});

/** Makes the op that gives a group another name. */
export function setGroupOp(
  g: string,
  state: Base,
  patch: { name: string },
  clock: Clock,
  rng: Rng,
): PhoneOp {
  const p = { name: normalizeText(patch.name, 'line') };
  return { ...base(g, clock, rng), k: 'group.set', ...on(state), p };
}

/** Makes the op that deletes a group, or brings it back. */
export function groupLifeOp(
  k: 'group.delete' | 'group.restore',
  g: string,
  state: Base,
  clock: Clock,
  rng: Rng,
): PhoneOp {
  return { ...base(g, clock, rng), k, ...on(state) };
}
