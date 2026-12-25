import type { SeatRow } from '@pitchkin/db';
import type { Effect, EntityKind, OpRecord, PhoneOp } from '@pitchkin/engine';
import type { Membership } from '../mw/member';
import type { Actor } from './actor';

/** A phone's op, or one like it that the Worker makes itself and that has no time of the phone's clock. */
export type Timed<T extends { at: number }> = Omit<T, 'at'> & { at: number | null };

/** A bill or a comment as it is now. */
export type EntityHead = {
  kind: EntityKind;
  rev: number;
  lastSeq: number;
  lastOpId: string;
  createdSeq: number;
  createdOpId: string;
  deleted: boolean;
  /** Its effect on the balances; for a deleted one what it was before. */
  effect: Effect | null;
  state: unknown;
  /** The bill a comment is on, also when the comment is deleted. */
  parentId: string | null;
  /** The ids of its files, as JSON text. */
  fileIds: string | null;
  /** The op that made it what it is. */
  head: OpRecord;
};

/**
 * Everything planning may look at. Of the maps, members, aliases, taken, seats and groupOps go by
 * group; entities and chains by '<group>/<entity>', a group's own chain by '<group>/<group>'; targets
 * by '<group>/<seq>'. What an op needs and is not in them does not exist, or is not the caller's to see.
 */
export type PlanInput = {
  now: number;
  actor: Actor;
  members: ReadonlyMap<string, Membership>;
  /** What the members of each group see in place of the device's id. */
  aliases: ReadonlyMap<string, string>;
  /** The groups that exist already under the id of a new one. */
  taken: ReadonlyMap<string, { createdBy: string | null; firstOpId: string }>;
  seats: ReadonlyMap<string, SeatRow[]>;
  entities: ReadonlyMap<string, EntityHead>;
  /** The current op of each group's settings. */
  groupOps: ReadonlyMap<string, OpRecord>;
  /** The ops of a thing since the revision an op was made on, oldest first; the oldest may be missing. */
  chains: ReadonlyMap<string, OpRecord[]>;
  /** How many places of guests a reset of each group's link would end. */
  grants: ReadonlyMap<string, number>;
  /** Ops at the seqs that were asked for. */
  targets: ReadonlyMap<string, OpRecord>;
  /** How far the parts that grow with a group were read; without it, everything there is was read. */
  read?: ReadSoFar;
  caps: {
    deviceOps: number;
    groupOps: number;
    /** The bytes of ops that a device and a group may store. */
    deviceBytes: number;
    groupBytes: number;
    /** The resets of a group's link, for those the link let in and for those with a claimed name. */
    guestResets: number;
    accountResets: number;
    guestDeletes: number;
    accountDeletes: number;
    seats: number;
    currencies: number;
    /** The names that whoever is there by the link must leave free. */
    guestSeatMargin: number;
    /** The bytes of the ops that all conflicts of one answer may bring. */
    conflictBytes: number;
  };
  ops: readonly PhoneOp[];
};

/** What happened to a thing since a revision, as it is asked for: the group, the seq of the thing's last op, the revision. */
export type SinceItem = { g: string; s: number; b: number };

/** The key of such a question. */
export const sinceKey = ({ g, s, b }: SinceItem): string => `${g}/${s}/${b}`;

/**
 * How far the parts of a group were read that grow with it: all its names, the number of its guests, and
 * what happened to a thing since a revision. They are read only for an op that got past every refusal
 * which needs none of them, so an op that is refused costs a few rows however large or old its group is.
 */
export type ReadSoFar = {
  /** The groups all of whose names were read. Of the others, only the names that ops are about. */
  names: ReadonlySet<string>;
  /** The names that were looked for one by one, by '<group>/<name>', whether they are there or not. */
  asked: ReadonlySet<string>;
  /** The groups whose guests were counted. */
  counted: ReadonlySet<string>;
  /** The questions about what happened since that were read, by key; null when none is read today. */
  since: ReadonlySet<string> | null;
};

/** One of those parts, which an op turned out to need. */
export type Want = { names: string } | { guests: string } | { since: SinceItem };

/** Says that planning an op needs a part which was not read. Nothing has changed when it is thrown. */
export class Missing extends Error {
  readonly want: Want;

  /** Creates it for the part that is missing. */
  constructor(want: Want) {
    super('missing');
    this.name = 'Missing';
    this.want = want;
  }
}
