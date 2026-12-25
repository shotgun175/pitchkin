import type { GoneReason } from '@pitchkin/engine';
import { BATCH_LIMITS } from './outbox';
import { Tries } from './tries';
import type { OutboxItem } from './types';

/** How a round ended and what the app has to say about it. */
export type SyncOutcome = {
  /** 'done' only when nothing is left that a round could do; 'waiting' when something is, now or later. */
  status:
    | 'done'
    | 'offline'
    | 'waiting'
    | 'busy'
    | 'refresh'
    | 'maintenance'
    | 'signed_out'
    | 'device_revoked';
  /** How many queued changes were given up because somebody else had made them. */
  discarded: number;
  /** How many ops the pulls brought. */
  newOps: number;
  /** Every group the server said has left, once each. */
  gone: { g: string; why: GoneReason }[];
};

/** The end of a round, with what it says about the next. */
export type End = {
  status: SyncOutcome['status'];
  wait: 'gap' | 'backoff' | 'midnight' | 'told' | 'none';
  /** The least wait the server asks for, in seconds. */
  retryAfter?: number;
};

export const DONE: End = { status: 'done', wait: 'gap' };
export const FAILED: End = { status: 'waiting', wait: 'backoff' };
/** Something is left to do, but nothing failed, so others' changes go on coming as always. */
export const LEFT: End = { status: 'waiting', wait: 'gap' };

/** What one round knows. */
export type Round = {
  outcome: Omit<SyncOutcome, 'status'>;
  requests: number;
  /** The number of sign-ins when the round last looked; what it knows is of the person here then. */
  signIns: number;
  /** Says that an answer of this round named the person who is here. */
  isConfirmed: boolean;
  /** The sets of groups still to be pulled, each a request; null when that is to be worked out. */
  asks: string[][] | null;
  /** Set for a change sent at once: its group is the only one the round is about. */
  only: string | null;
  /** Groups to ask for although their copy is to be loaded, to learn whether they left. */
  inDoubt: Set<string>;
  /** The groups that were loaded, to be pulled once more for what happened while the pages came. */
  loaded: string[];
  /** Says that the account has more events. */
  hasMoreEvents: boolean;
  weight: number;
  bytes: number;
  /** The batch that failed, until a request without ops tells whether the server works at all. */
  failed: OutboxItem[] | null;
  /** Looks for the group that makes a pull fail: first a pull of none, then halves. */
  hunt: 'none' | 'control' | 'halves';
  /** How many requests looked for it. */
  hunted: number;
  /** How many answers said that the server was too busy. */
  busy: number;
  /** What got nowhere in this round, and how often. */
  tries: Tries;
};

/** The state of a round at its start. */
export function newRound(only: string | null, signIns: number): Round {
  return {
    outcome: { discarded: 0, newOps: 0, gone: [] },
    requests: 0,
    signIns,
    isConfirmed: false,
    asks: null,
    only,
    inDoubt: new Set(),
    loaded: [],
    hasMoreEvents: false,
    weight: BATCH_LIMITS.weight,
    bytes: BATCH_LIMITS.bytes,
    failed: null,
    hunt: 'none',
    hunted: 0,
    busy: 0,
    tries: new Tries(),
  };
}

/** Forgets what the round knows of who is here and what is to be asked. */
export function startOver(round: Round, signIns: number): void {
  round.signIns = signIns;
  round.isConfirmed = false;
  round.asks = null;
  round.failed = null;
  round.hunt = 'none';
  round.inDoubt.clear();
  round.loaded = [];
  round.hasMoreEvents = false;
}
