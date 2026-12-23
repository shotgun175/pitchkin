import {
  applyRedaction,
  deltaOf,
  effectOf,
  isTombstone,
  isUndoable,
  TOMBSTONE,
  undoState,
  type Effect,
  type EntityKind,
  type OpKind,
  type OpRecord,
  type RedactState,
} from '@pitchkin/engine';
import fc from 'fast-check';
import { billState, type BillInput } from './bill';
import { NAMES } from './names';
import { TEST_EPOCH } from './rng';

/** A canonical UUID for a script's nth op; the variant digit 9 keeps it apart from the ids below. */
function opId(seq: number): string {
  return `0199f2a0-0000-7000-9000-${seq.toString(16).padStart(12, '0')}`;
}

/**
 * Writes a valid op log for one group the way the Worker numbers it (spec 7.5, 7.10, 8.5):
 * gapless seqs, revisions, prev_seq chains, undo states and deltas, and redactions that rewrite
 * earlier ops in place as the server does. Tests fold its ops.
 */
export class GroupScript {
  /** The group's id. */
  readonly groupId: string;
  /** Every op written so far, in seq order. */
  readonly ops: OpRecord[] = [];
  /** Each entity's head op. */
  private readonly heads = new Map<string, OpRecord>();

  /** Starts an empty log for a group. */
  constructor(groupId: string) {
    this.groupId = groupId;
  }

  /** The head op of an entity, if it has one. */
  head(entityId: string): OpRecord | undefined {
    return this.heads.get(entityId);
  }

  /** Appends one op; a money op's delta is the change from the entity's previous live state. */
  private write(
    kind: OpKind,
    entityKind: EntityKind,
    entityId: string,
    state: Record<string, unknown>,
    undoes: number | null,
  ): OpRecord {
    const event = entityKind === 'event';
    const before = event ? undefined : this.heads.get(entityId);
    const seq = this.ops.length + 1;
    const live = (op: OpRecord | undefined): Effect | null =>
      op === undefined || isTombstone(op.state) ? null : effectOf(op.entity_kind, op.state);
    const money = entityKind === 'expense' || entityKind === 'payment';
    const op: OpRecord = {
      group_id: this.groupId,
      seq,
      op_id: opId(seq),
      bundle_id: null,
      kind,
      entity_kind: entityKind,
      entity_id: entityId,
      rev: event ? 0 : (before?.rev ?? 0) + 1,
      prev_seq: event ? null : (before?.seq ?? null),
      undoes_seq: undoes,
      actor_seat_id: null,
      actor_kind: 'system',
      device_id: null,
      state,
      patch: null,
      delta: money
        ? deltaOf(live(before), isTombstone(state) ? null : effectOf(entityKind, state))
        : null,
      client_at: null,
      created_at: TEST_EPOCH + seq * 1000,
      schema_v: 1,
      redacted_at: null,
    };
    this.ops.push(op);
    if (!event) this.heads.set(entityId, op);
    return op;
  }

  /** group.create: a trip group in USD. */
  createGroup(name = 'Lakeside cabin weekend'): OpRecord {
    return this.write(
      'group.create',
      'group',
      this.groupId,
      { name, t: 'trip', cur: 'USD', simp: 0 },
      null,
    );
  }

  /** seat.add: a new name. */
  addSeat(seatId: string, name: string): OpRecord {
    return this.write('seat.add', 'seat', seatId, { name, st: 'active' }, null);
  }

  /** seat.set: a new name for a seat. */
  renameSeat(seatId: string, name: string): OpRecord {
    return this.write('seat.set', 'seat', seatId, { ...this.heads.get(seatId)?.state, name }, null);
  }

  /** seat.set: a household label for a seat. */
  setHousehold(seatId: string, hh: string): OpRecord {
    return this.write('seat.set', 'seat', seatId, { ...this.heads.get(seatId)?.state, hh }, null);
  }

  /** seat.claim: a seat becomes an account's. */
  claimSeat(seatId: string, acct: string): OpRecord {
    const state = { ...this.heads.get(seatId)?.state, acct };
    return this.write('seat.claim', 'seat', seatId, state, null);
  }

  /** seat.merge: a seat that counts as another one from now on. */
  mergeSeat(seatId: string, into: string): OpRecord {
    const state = { ...this.heads.get(seatId)?.state, st: 'merged', into };
    return this.write('seat.merge', 'seat', seatId, state, null);
  }

  /** seat.forget and its redact event: the name and the household leave every op of the seat. */
  forgetSeat(seatId: string): OpRecord {
    const state: Record<string, unknown> = {
      ...this.heads.get(seatId)?.state,
      name: 'Former member',
    };
    delete state['hh'];
    this.write('seat.forget', 'seat', seatId, state, null);
    return this.redact({ id: seatId, kind: 'seat' }, { name: 'Former member' }, ['hh']);
  }

  /** comment.add: a comment on a bill. */
  addComment(entityId: string, on: string, text: string): OpRecord {
    return this.write('comment.add', 'comment', entityId, { on, text }, null);
  }

  /** expense.put: a new bill, or a new version of one. */
  putBill(entityId: string, input: BillInput): OpRecord {
    return this.write('expense.put', 'expense', entityId, billState(entityId, input), null);
  }

  /** expense.delete: the bill's tombstone. */
  deleteBill(entityId: string): OpRecord {
    return this.write('expense.delete', 'expense', entityId, { ...TOMBSTONE }, null);
  }

  /** Undoes an entity's head op (spec 7.10); undefined when it has none, it is final, or it created a group or seat. */
  undoHead(entityId: string): OpRecord | undefined {
    const target = this.heads.get(entityId);
    if (target === undefined || !isUndoable(target.kind)) return undefined;
    if (
      target.prev_seq === null &&
      (target.entity_kind === 'group' || target.entity_kind === 'seat')
    )
      return undefined;
    const before = target.prev_seq === null ? null : (this.ops[target.prev_seq - 1] ?? null);
    const state = undoState(target, before) as Record<string, unknown>;
    return this.write('undo', target.entity_kind, entityId, { ...state }, target.seq);
  }

  /** A redact event over every live op of one seat, bill or comment, rewriting those ops in place as the server does (spec 7.10). */
  redact(
    entity: { readonly id: string; readonly kind: 'seat' | 'expense' | 'comment' },
    set: NonNullable<RedactState['set']>,
    unset?: NonNullable<RedactState['unset']>,
  ): OpRecord {
    const seqs = this.ops
      .filter(
        (op) =>
          op.entity_id === entity.id && op.entity_kind === entity.kind && !isTombstone(op.state),
      )
      .map((op) => op.seq);
    if (seqs.length === 0) throw new Error('redact: nothing to redact');
    const redaction: RedactState = {
      e: entity.id,
      ek: entity.kind,
      seqs,
      set: { ...set },
      ...(unset === undefined ? {} : { unset }),
    };
    const at = TEST_EPOCH + (this.ops.length + 1) * 1000;
    for (const seq of seqs) {
      const op = this.ops[seq - 1] as OpRecord;
      this.ops[seq - 1] = {
        ...op,
        state: applyRedaction(op.state, redaction) as Record<string, unknown>,
        redacted_at: at,
      };
    }
    const head = this.heads.get(entity.id);
    if (head !== undefined && seqs.includes(head.seq))
      this.heads.set(entity.id, this.ops[head.seq - 1] as OpRecord);
    return this.write('redact', 'event', this.groupId, { ...redaction }, null);
  }

  /** A file.purge event for a file whose bytes are gone (spec 7.5, P2). */
  purgeFile(fileId: string): OpRecord {
    return this.write('file.purge', 'event', this.groupId, { id: fileId }, null);
  }
}

/** The fixed ids random scripts use: one group, four seats, four bills and two files. */
export const SCRIPT_GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
export const SCRIPT_SEATS = ['s000000001', 's000000002', 's000000003', 's000000004'] as const;
export const SCRIPT_BILLS = [1, 2, 3, 4].map((n) => `0199f2a0-0000-7000-8000-00000000000${n}`);
export const SCRIPT_FILES = [
  '0199f2a0-0000-7000-8000-0000000000f1',
  '0199f2a0-0000-7000-8000-0000000000f2',
];
/** Two comments, each on one of the bills, and an account that claims seats. */
export const SCRIPT_COMMENTS = [
  '0199f2a0-0000-7000-8000-0000000000c1',
  '0199f2a0-0000-7000-8000-0000000000c2',
];
export const SCRIPT_ACCOUNT = '0199f2a0-0000-7000-8000-0000000000ac';
/** Two, zero and three decimals, so scripts hold several currencies at once (spec 12.3). */
export const SCRIPT_CURRENCIES = ['USD', 'JPY', 'KWD'] as const;

/** One step of a random script; indexes wrap around the fixed ids. */
export type ScriptCommand =
  | {
      readonly do: 'put';
      readonly bill: number;
      readonly tot: number;
      readonly seats: number;
      readonly payer: number;
      readonly shares: boolean;
      /** Which of SCRIPT_CURRENCIES the bill is in; an edit may move a bill to another currency. */
      readonly cur: number;
      /** Whether a second seat pays part of the bill. */
      readonly twoPayers: boolean;
    }
  | { readonly do: 'delete'; readonly bill: number }
  | { readonly do: 'undo'; readonly target: number }
  | { readonly do: 'rename'; readonly seat: number; readonly name: number }
  | { readonly do: 'redact'; readonly seat: number }
  | { readonly do: 'purge'; readonly file: number }
  | { readonly do: 'household'; readonly seat: number }
  | { readonly do: 'claim'; readonly seat: number }
  | { readonly do: 'merge'; readonly seat: number; readonly into: number }
  | { readonly do: 'forget'; readonly seat: number }
  | { readonly do: 'comment'; readonly comment: number; readonly bill: number }
  | { readonly do: 'erase'; readonly entity: number };

/** Picks the item at an index that wraps around a list. */
function wrap<T>(items: readonly T[], index: number): T {
  return items[index % items.length] as T;
}

/** Runs a command on one seat, unless it would not be valid at that point. */
function runSeatCommand(
  script: GroupScript,
  command: Extract<ScriptCommand, { do: 'household' | 'claim' | 'merge' | 'forget' }>,
): void {
  const seat = wrap(SCRIPT_SEATS, command.seat);
  const state = script.head(seat)?.state ?? {};
  if (command.do === 'forget') script.forgetSeat(seat);
  else if (command.do === 'household') script.setHousehold(seat, 'Maple Street');
  else if (state['st'] !== 'active') return;
  else if (command.do === 'merge') {
    const into = wrap(SCRIPT_SEATS, command.into);
    if (into !== seat) script.mergeSeat(seat, into);
  } else if (state['acct'] === undefined) script.claimSeat(seat, SCRIPT_ACCOUNT);
}

/** Erases the words of a bill or a comment in every version, unless it has no live one. */
function erase(script: GroupScript, id: string): void {
  if (!script.ops.some((op) => op.entity_id === id && !isTombstone(op.state))) return;
  if (SCRIPT_COMMENTS.includes(id)) script.redact({ id, kind: 'comment' }, { text: '(erased)' });
  else script.redact({ id, kind: 'expense' }, { d: '(erased)' });
}

/** Runs commands against a new group of four seats, skipping any that would not be valid at that point. */
export function runScript(groupId: string, commands: readonly ScriptCommand[]): GroupScript {
  const script = new GroupScript(groupId);
  script.createGroup();
  SCRIPT_SEATS.forEach((seat, index) => script.addSeat(seat, wrap(NAMES, index)));
  for (const command of commands) {
    if (command.do === 'put') {
      const id = wrap(SCRIPT_BILLS, command.bill);
      const head = script.head(id);
      if (head !== undefined && isTombstone(head.state)) continue;
      const seats = SCRIPT_SEATS.slice(0, 1 + (command.seats % SCRIPT_SEATS.length));
      const split = command.shares
        ? {
            m: 'shares' as const,
            in: Object.fromEntries(seats.map((seat, index) => [seat, 1_000 * index])),
          }
        : { m: 'equal' as const, in: { seats } };
      const first = wrap(SCRIPT_SEATS, command.payer);
      const part = Math.floor(command.tot / 3);
      const pay =
        command.twoPayers && part > 0
          ? [
              { s: first, a: command.tot - part },
              { s: wrap(SCRIPT_SEATS, command.payer + 1), a: part },
            ]
          : [{ s: first, a: command.tot }];
      if (command.shares && seats.length === 1) continue;
      script.putBill(id, {
        tot: command.tot,
        split,
        pay,
        cur: wrap(SCRIPT_CURRENCIES, command.cur),
      });
    } else if (command.do === 'delete') {
      const id = wrap(SCRIPT_BILLS, command.bill);
      const head = script.head(id);
      if (head !== undefined && !isTombstone(head.state)) script.deleteBill(id);
    } else if (command.do === 'undo') {
      script.undoHead(wrap([...SCRIPT_BILLS, ...SCRIPT_SEATS, groupId], command.target));
    } else if (command.do === 'comment') {
      const id = wrap(SCRIPT_COMMENTS, command.comment);
      if (script.head(id) === undefined)
        script.addComment(id, wrap(SCRIPT_BILLS, command.bill), 'Thanks for dinner');
    } else if (command.do === 'erase') {
      erase(script, wrap([...SCRIPT_BILLS, ...SCRIPT_COMMENTS], command.entity));
    } else if (command.do === 'rename') {
      script.renameSeat(wrap(SCRIPT_SEATS, command.seat), wrap(NAMES, command.name));
    } else if (command.do === 'redact') {
      script.redact(
        { id: wrap(SCRIPT_SEATS, command.seat), kind: 'seat' },
        { name: 'Former member' },
      );
    } else if (command.do === 'purge') {
      script.purgeFile(wrap(SCRIPT_FILES, command.file));
    } else {
      runSeatCommand(script, command);
    }
  }
  return script;
}

/** A random step: bills put, edited and deleted, undos, renames, redactions and purges. */
const commandArb: fc.Arbitrary<ScriptCommand> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('put' as const),
      bill: fc.nat(),
      tot: fc.oneof(
        fc.integer({ min: 1, max: 100_000 }),
        fc.constantFrom(10_000_000_000_000, 9_999_999_999_999),
      ),
      seats: fc.nat(),
      payer: fc.nat(),
      shares: fc.boolean(),
      cur: fc.nat(),
      twoPayers: fc.boolean(),
    }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('delete' as const), bill: fc.nat() }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('undo' as const), target: fc.nat() }) },
  {
    weight: 1,
    arbitrary: fc.record({ do: fc.constant('rename' as const), seat: fc.nat(), name: fc.nat() }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('redact' as const), seat: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('purge' as const), file: fc.nat() }) },
);

/** 1 to 40 random steps (spec 12.3: op sequences). A property that changes its script builds a fresh one with runScript. */
export const commandsArb: fc.Arbitrary<ScriptCommand[]> = fc.array(commandArb, {
  minLength: 1,
  maxLength: 40,
  size: 'medium',
});

/**
 * A step of the kinds that commandsArb leaves out: claims, merges, comments and erased words. A
 * comment and an erasure weigh more, because an erasure does nothing until its bill or comment is
 * there.
 */
const otherCommandArb: fc.Arbitrary<ScriptCommand> = fc.oneof(
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constantFrom('household' as const, 'claim' as const, 'forget' as const),
      seat: fc.nat(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ do: fc.constant('merge' as const), seat: fc.nat(), into: fc.nat() }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant('comment' as const),
      comment: fc.nat(),
      bill: fc.nat(),
    }),
  },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('erase' as const), entity: fc.nat() }) },
);

/**
 * 15 to 60 random steps of every kind, for a property that reads heads and redactions: long enough
 * that a log cut anywhere has mostly seen several kinds before the cut.
 */
export const everyCommandsArb: fc.Arbitrary<ScriptCommand[]> = fc.array(
  fc.oneof(commandArb, otherCommandArb),
  { minLength: 15, maxLength: 60, size: 'medium' },
);

/** A valid op log for SCRIPT_GROUP from random steps. */
export const scriptArb: fc.Arbitrary<GroupScript> = commandsArb.map((commands) =>
  runScript(SCRIPT_GROUP, commands),
);
