import * as v from 'valibot';
import { isObject } from '../json';
import {
  cappedList,
  checkAt,
  DEVICE_ALIAS,
  entityId,
  jsonObject,
  seatId,
  SHORT_ID,
  text,
  timestamp,
  UUID,
  wholeNumber,
} from '../schemas/common';
import { parseWith, type Issue, type IssueCode } from '../schemas/issues';
import type { OpKind, OpRecord } from '../schemas/op';
import { LIMITS } from '../text/normalize';
import type { RejectReason } from './codes';
import { CSP_DIRECTIVES, type AccountEventKind } from './events';
import { linkSecret, shaped } from './fields';
import { SYNC_LIMITS } from './limits';

/** The op kinds a phone may send; the Worker writes the others itself. */
export const PHONE_KINDS: ReadonlySet<OpKind> = new Set<OpKind>([
  'group.create',
  'group.set',
  'group.delete',
  'group.restore',
  'seat.add',
  'seat.set',
  'expense.put',
  'expense.delete',
  'comment.add',
  'comment.delete',
  'undo',
  'version.restore',
  'link.set',
  'link.reset',
]);

/** The secret a phone holds for a group's link and the one it asks for; null while sharing is off. */
export type LinkChange = { from: string | null; to: string | null };

/**
 * One change a phone asks for: its op id, its group and when it was made. `ep` is the group's epoch
 * on the copy that `b` was read from; creates and link ops need none. `e` is the entity, `b` the
 * revision the change was made on, `s` a whole state, `p` a patch and `u` the seq to go back to.
 */
export type PhoneOp = { id: string; g: string; at: number; ep?: number } & (
  | {
      k: 'group.create';
      s: unknown;
      create: {
        kind: 'group' | 'friend' | 'personal';
        seat: { id: string; name: string };
        link: string;
      };
    }
  | { k: 'group.set'; b: number; p: Record<string, unknown> }
  | { k: 'group.delete' | 'group.restore'; b: number }
  | { k: 'seat.add'; e: string; s: unknown }
  | { k: 'seat.set'; e: string; b: number; p: Record<string, unknown> }
  /** A base revision of 0 creates the bill. */
  | { k: 'expense.put'; e: string; b: number; s: unknown }
  | { k: 'comment.add'; e: string; s: unknown }
  | { k: 'expense.delete' | 'comment.delete'; e: string; b: number }
  | {
      k: 'undo' | 'version.restore';
      ek: 'group' | 'seat' | 'expense' | 'comment';
      e: string;
      b: number;
      u: number;
    }
  | { k: 'link.set' | 'link.reset'; link: LinkChange }
  /** Any other kind, from a newer phone: it is refused on its own, so nothing else of it is kept. */
  | { k: 'unsupported' }
  /**
   * An op that does not fit its kind, `of`, with what is wrong at paths inside it; refused on its own
   * too. A kind that is no text at all leaves `of` null.
   */
  | { k: 'malformed'; of: OpKind | null; issues: readonly Issue[] }
);

/** The body of a sync. */
export type SyncRequest = {
  /** The me.tag of the last reply this phone stored; null before its first. */
  tag: string | null;
  /**
   * The account the phone takes to be signed in, null for a guest and before the first reply. A guest
   * who signs in keeps the tag, so only this tells a guest's ops from those of the account.
   */
  account: string | null;
  /** The last seq the phone holds of each group. */
  cursors: Record<string, number>;
  account_seq: number | null;
  account_rev: number | null;
  /** The phone's app version: 1 to 40 printable ASCII characters. */
  client_version: string;
  ops: PhoneOp[];
  /** How often the page's security policy was violated since the last sync, in all and by directive. */
  /**
   * What went wrong on the phone: violations of the content policy, in all and by directive, and in
   * `sums` how many groups did not add up to the server's balances after they were loaded again.
   */
  diag: { csp: number; dirs: Record<string, number>; sums: number } | null;
};

/** The most that one sync reports of anything: violations in all and by directive, groups that are off. */
const MAX_VIOLATIONS = 1_000;

/** The largest whole number JSON carries exactly. */
const MAX = Number.MAX_SAFE_INTEGER;

/** The fields every op has: the three without which it cannot be answered, and its epoch. */
const identity = { id: entityId, g: entityId, at: timestamp };
const envelope = {
  ...identity,
  ep: v.exactOptional(wholeNumber(1, MAX, 'amount')),
};

/** The revision a change was made on. */
const base = wholeNumber(0, MAX, 'amount');

/** The link before and after a change. */
const link = v.strictObject({ from: v.nullable(linkSecret), to: v.nullable(linkSecret) }, 'type');

/** One op of a kind a phone may send. Its state is checked later, when the op is planned. */
export const KnownOpSchema = v.variant(
  'k',
  [
    v.strictObject(
      {
        ...envelope,
        k: v.literal('group.create'),
        s: v.unknown(),
        create: v.strictObject(
          {
            kind: v.picklist(['group', 'friend', 'personal'], 'enum'),
            seat: v.strictObject({ id: seatId, name: text('line', LIMITS.seatName) }, 'type'),
            link: linkSecret,
          },
          'type',
        ),
      },
      'type',
    ),
    v.strictObject({ ...envelope, k: v.literal('group.set'), b: base, p: jsonObject }, 'type'),
    v.strictObject(
      { ...envelope, k: v.picklist(['group.delete', 'group.restore']), b: base },
      'type',
    ),
    v.strictObject({ ...envelope, k: v.literal('seat.add'), e: seatId, s: v.unknown() }, 'type'),
    v.strictObject(
      { ...envelope, k: v.literal('seat.set'), e: seatId, b: base, p: jsonObject },
      'type',
    ),
    v.strictObject(
      { ...envelope, k: v.literal('expense.put'), e: entityId, b: base, s: v.unknown() },
      'type',
    ),
    v.strictObject(
      { ...envelope, k: v.literal('comment.add'), e: entityId, s: v.unknown() },
      'type',
    ),
    v.strictObject(
      { ...envelope, k: v.picklist(['expense.delete', 'comment.delete']), e: entityId, b: base },
      'type',
    ),
    v.pipe(
      v.strictObject(
        {
          ...envelope,
          k: v.picklist(['undo', 'version.restore']),
          ek: v.picklist(['group', 'seat', 'expense', 'comment'], 'entity_kind'),
          e: v.string('type'),
          b: base,
          u: wholeNumber(1, MAX, 'amount'),
        },
        'type',
      ),
      checkAt('e', (op) => (op.ek === 'seat' ? SHORT_ID : UUID).test(op.e), 'id'),
    ),
    v.strictObject({ ...envelope, k: v.literal('link.set'), link }, 'type'),
    v.strictObject(
      {
        ...envelope,
        k: v.literal('link.reset'),
        link: v.pipe(
          link,
          checkAt('to', ({ to }) => to !== null, 'invalid'),
        ),
      },
      'type',
    ),
  ],
  'kind',
);

/** Reads one op that has its id, group and time. */
function readOp(op: Record<string, unknown>): PhoneOp {
  const { id, g, at } = op as Pick<PhoneOp, 'id' | 'g' | 'at'>;
  const of = typeof op['k'] === 'string' ? (op['k'] as OpKind) : null;
  if (of !== null && !PHONE_KINDS.has(of)) return { id, g, at, k: 'unsupported' };
  const known = parseWith(KnownOpSchema, op);
  return known.ok ? known.value : { id, g, at, k: 'malformed', of, issues: known.issues };
}

/**
 * One op of a sync. Only an op without a sound id, group or time refuses the whole request, because
 * no result could name it. Anything else wrong with an op, a kind this Worker does not know included,
 * refuses that op alone: otherwise the changes queued beside it would never arrive.
 */
const PhoneOpSchema = v.pipe(
  jsonObject,
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const { value: op } = dataset;
    for (const key of ['id', 'g', 'at'] as const) {
      const result = parseWith(identity[key], op[key]);
      if (result.ok) continue;
      const [issue] = result.issues;
      const message = Object.hasOwn(op, key) ? (issue as Issue).code : 'missing';
      addIssue({
        message,
        path: [{ type: 'object', origin: 'value', input: op, key, value: op[key] }],
      });
    }
  }),
  v.transform(readOp),
);

/** The entity an op changes, as one text; a group's own ops and its link ops change the group. */
function entityOf(op: PhoneOp): string {
  return `${op.g}/${'e' in op ? op.e : op.g}`;
}

/**
 * The ops of one request. Each id comes once, because a result is matched to its op by the id. Each
 * entity comes once too: a second change would need the first one's result. An op that is refused on
 * its own changes nothing, so only its id counts.
 */
const ops = v.pipe(
  cappedList(PhoneOpSchema, SYNC_LIMITS.ops),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const ids = new Set<string>();
    const entities = new Set<string>();
    dataset.value.forEach((op, index) => {
      const entity = op.k === 'unsupported' || op.k === 'malformed' ? null : entityOf(op);
      if (ids.has(op.id) || (entity !== null && entities.has(entity))) {
        addIssue({
          message: 'invalid',
          path: [{ type: 'array', origin: 'value', input: dataset.value, key: index, value: op }],
        });
      }
      ids.add(op.id);
      if (entity !== null) entities.add(entity);
    });
  }),
);

/** Says whether a value is a whole number from 0 to max. */
function isCount(value: unknown, max: number): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max;
}

/** What is wrong with a map of cursors, or null. */
function cursorProblem(input: Record<string, unknown>): IssueCode | null {
  const entries = Object.entries(input);
  if (entries.length > SYNC_LIMITS.groupsPerRequest) return 'too_long';
  if (!entries.every(([group]) => UUID.test(group))) return 'id';
  return entries.every(([, seq]) => isCount(seq, MAX)) ? null : 'amount';
}

/** Cursors by group id. An issue names the map and never a key, because an error holds no group id. */
const cursors = v.pipe(
  v.custom<Record<string, number>>(isObject, 'type'),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const message = cursorProblem(dataset.value);
    if (message !== null) addIssue({ message });
  }),
);

/** Violations by directive. A name not on the list is dropped: a later browser may bring a new one. */
const directives = v.pipe(
  jsonObject,
  v.transform((input): Record<string, unknown> => {
    const known = CSP_DIRECTIVES.filter((name) => Object.hasOwn(input, name));
    return Object.fromEntries(known.map((name) => [name, input[name]]));
  }),
  v.custom<Record<string, number>>(
    (input) => Object.values(input as object).every((n) => isCount(n, MAX_VIOLATIONS)),
    'amount',
  ),
);

/** The body of a sync. Every schema in it is strict, and no issue holds a value that was sent. */
export const SyncRequestSchema: v.GenericSchema<unknown, SyncRequest> = v.strictObject(
  {
    tag: v.nullable(shaped(DEVICE_ALIAS)),
    account: v.nullable(entityId),
    cursors,
    account_seq: v.nullable(wholeNumber(0, MAX, 'amount')),
    account_rev: v.nullable(wholeNumber(0, MAX, 'amount')),
    client_version: shaped(/^[ -~]{1,40}$/),
    ops,
    diag: v.nullable(
      v.strictObject(
        {
          csp: wholeNumber(0, MAX_VIOLATIONS, 'amount'),
          dirs: directives,
          sums: wholeNumber(0, MAX_VIOLATIONS, 'amount'),
        },
        'type',
      ),
    ),
  },
  'type',
);

/** What became of one op. A conflict brings the entity's current op and those since the phone's base. */
export type OpResult = { id: string } & (
  | { status: 200; seq: number; rev: number; replay?: 1 }
  | {
      status: 409;
      code: 'conflict';
      head: OpRecord | null;
      since: OpRecord[];
      more?: 1;
      link?: { secret: string | null; epoch: number };
    }
  | { status: 409; code: 'busy' }
  | { status: 403; code: 'forbidden' }
  | { status: 404; code: 'not_found' }
  | {
      status: 422;
      code: 'rejected' | 'name_invalid';
      reason: RejectReason;
      issues?: Issue[];
      seat?: string;
    }
  | { status: 429; code: 'daily_cap' | 'group_daily_cap'; retry_after: number }
);

/** Why a group the phone holds is no longer among its groups. */
export type GoneReason = 'purged' | 'signed_out' | 'link_reset' | 'claimed' | 'removed' | 'unknown';

/** One group the caller belongs to; boot asks the phone to load it from the start. */
export type MembershipRow = {
  g: string;
  seat: string;
  via: 'account' | 'guest';
  kind: string;
  name: string;
  head_seq: number;
  rev: number;
  epoch: number;
  balances: Record<string, Record<string, number>>;
  link_secret: string | null;
  link_epoch: number;
  deleted_at: number | null;
  purge_after: number | null;
  boot?: 1;
};

/** One event of the caller's account. */
export type AccountEvent = {
  seq: number;
  kind: AccountEventKind;
  payload: Record<string, unknown> | null;
  at: number;
};

/** Everything about the account the phone keeps a copy of. */
export type AccountSet = {
  profile: {
    id: string;
    name: string;
    email: string | null;
    role: 'member' | 'owner';
    currency: string;
    locale: string;
    time_zone: string | null;
  };
  contacts: unknown[];
  contact_seats: unknown[];
  blocks: unknown[];
  invites: unknown[];
};

/** The settings a sync brings: push, the oldest app version still served, and notices. */
export type SyncConfig = {
  vapid: { key: string; fp: string };
  push: { fp: string; subscribed: boolean; ep: string | null };
  min_version: string;
  notices: { id: string; code: string; since: number; text: string }[];
};

/**
 * Who a phone is to the server: the account, null for a guest, and the name of its device. The name is a
 * hash that only this device hears; it opens nothing, and no member of a group sees it.
 */
export type Me = { account: string | null; tag: string };

/** The answer to a sync. */
export type SyncReply = {
  now: number;
  me: Me;
  groups: MembershipRow[];
  gone: { g: string; why: GoneReason }[];
  results: OpResult[];
  ops: OpRecord[];
  more: boolean;
  account: {
    seq: number;
    rev: number;
    events: AccountEvent[];
    more: boolean;
    set: AccountSet | null;
  } | null;
  config: SyncConfig;
};

/** One name of a group as a bootstrap brings it. */
export type SeatView = {
  id: string;
  name: string;
  hh: string | null;
  acct: string | null;
  st: 'active' | 'removed' | 'merged';
  into: string | null;
  rev: number;
  last_seq: number;
};

/** One page of a group loaded from the start; the first page also brings what the others lack. */
export type BootstrapReply = {
  g: string;
  head_seq: number;
  epoch: number;
  ops: OpRecord[];
  after: string | null;
  first: {
    group: OpRecord;
    seats: SeatView[];
    files: unknown[];
    recent: OpRecord[];
    balances: MembershipRow['balances'];
  } | null;
};

/** One page of a group's older ops. */
export type HistoryReply = { ops: OpRecord[]; more: boolean };
