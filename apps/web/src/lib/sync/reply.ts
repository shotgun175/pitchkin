import {
  DEVICE_ALIAS,
  isObject,
  SHORT_ID,
  UUID,
  type BootstrapReply,
  type HistoryReply,
  type SyncReply,
} from '@pitchkin/engine';
import { canRead } from './apply';
import { rowsOn } from './bootstrap';

/** An answer that was read: its value, one from a newer server, or something that is no answer. */
export type Read<T> = { ok: T } | 'newer' | 'broken';

/** Says whether a value is of a shape. */
type Is = (value: unknown) => boolean;

const isText: Is = (value) => typeof value === 'string';
const isId: Is = (value) => typeof value === 'string' && UUID.test(value);
const isTag: Is = (value) => typeof value === 'string' && DEVICE_ALIAS.test(value);
const isSeat: Is = (value) => typeof value === 'string' && SHORT_ID.test(value);
const isAmount: Is = (value) => Number.isSafeInteger(value);
/** A place in a log, a revision, an epoch or a time. */
const isCount: Is = (value) => isAmount(value) && (value as number) >= 0;
const isFlag: Is = (value) => typeof value === 'boolean';
const isWait: Is = (value) => typeof value === 'number' && value >= 0;
/** Says whether a value is null or of a shape. */
const orNull =
  (is: Is): Is =>
  (value) =>
    value === null || is(value);
/** Says whether a value is missing or of a shape. */
const ifThere =
  (is: Is): Is =>
  (value) =>
    value === undefined || is(value);
/** Says whether a value is an object with these fields. More fields are fine: a later server has them. */
const has =
  (fields: Record<string, Is>): Is =>
  (value) =>
    isObject(value) && Object.entries(fields).every(([name, is]) => is(value[name]));
/** Says whether a value is a list of values of a shape. */
const listOf =
  (is: Is): Is =>
  (value) =>
    Array.isArray(value) && value.every(is);
/** Says whether every value of an object is of a shape. */
const allOf =
  (is: Is): Is =>
  (value) =>
    isObject(value) && Object.values(value).every(is);

const isBalances = allOf(allOf(isAmount));

/** Says whether something says who a phone is. */
export const isMe = has({ tag: isTag, account: orNull(isId) });

const isConfig = has({
  vapid: has({ key: isText, fp: isText }),
  push: has({ fp: isText, subscribed: isFlag, ep: orNull(isText) }),
  min_version: isText,
  notices: listOf(has({ id: isText, code: isText, since: isAmount, text: isText })),
});

const isMembership = has({
  g: isId,
  seat: isSeat,
  via: isText,
  kind: isText,
  name: isText,
  head_seq: isCount,
  rev: isCount,
  epoch: isCount,
  balances: isBalances,
  link_secret: orNull(isText),
  link_epoch: isCount,
  deleted_at: orNull(isCount),
  purge_after: orNull(isCount),
});

/** What the phone reads of the answer to one op, by its status and code. */
const isResult: Is = (value) => {
  if (!has({ id: isText, status: isAmount })(value)) return false;
  const { status, code } = value as Record<string, unknown>;
  if (status === 200) return has({ seq: isCount, rev: isCount })(value);
  if (status === 409 && code === 'conflict')
    return has({
      head: orNull(isObject),
      since: listOf(isObject),
      link: ifThere(has({ secret: orNull(isText), epoch: isCount })),
    })(value);
  if (status === 422) return has({ reason: isText, issues: ifThere(listOf(isObject)) })(value);
  return status === 429 ? has({ code: isText, retry_after: isWait })(value) : isText(code);
};

const isEvent = has({ seq: isCount, kind: isText, payload: orNull(isObject), at: isAmount });

const isSet = has({
  profile: has({
    id: isId,
    name: isText,
    email: orNull(isText),
    role: isText,
    currency: isText,
    locale: isText,
    time_zone: orNull(isText),
  }),
  contacts: Array.isArray,
  contact_seats: Array.isArray,
  blocks: Array.isArray,
  invites: Array.isArray,
});

const isAccount = has({
  seq: isCount,
  rev: isCount,
  events: listOf(isEvent),
  more: isFlag,
  set: orNull(isSet),
});

const isReply = has({
  groups: listOf(isMembership),
  gone: listOf(has({ g: isId, why: isText })),
  results: listOf(isResult),
  ops: listOf(isObject),
  more: isFlag,
  account: orNull(isAccount),
});

const isFirst = has({
  group: isObject,
  seats: listOf(
    has({
      id: isSeat,
      name: isText,
      hh: orNull(isText),
      acct: orNull(isText),
      st: isText,
      into: orNull(isText),
      rev: isCount,
      last_seq: isCount,
    }),
  ),
  recent: listOf(isObject),
  balances: isBalances,
});

const isPage = has({
  g: isId,
  head_seq: isCount,
  epoch: isCount,
  ops: listOf(isObject),
  after: orNull(isId),
  first: orNull(isFirst),
});

const isHistory = has({ ops: listOf(isObject), more: isFlag });

/** Compares two versions number by number; a missing part counts as 0. */
export function isOlder(version: string, least: string): boolean {
  const [mine = [], theirs = []] = [version, least].map((text) =>
    text.split('.').map((part) => Number.parseInt(part, 10) || 0),
  );
  for (let at = 0; at < Math.max(mine.length, theirs.length); at += 1) {
    const difference = (mine[at] ?? 0) - (theirs[at] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

/**
 * Reads the answer to a sync, or null when a field that the phone would keep, send back or go through is
 * not what it should be: one such value in the store could stop the phone for good. Its op rows are read
 * once it is known whose they are. For an app that is too old only who is here and the settings are read,
 * since the rest may be of a shape it does not know.
 */
export function readSync(body: unknown, version: string): SyncReply | null {
  if (!has({ me: isMe, config: isConfig })(body)) return null;
  const reply = body as SyncReply;
  if (isOlder(version, reply.config.min_version)) return reply;
  if (!isReply(body)) return null;
  const { account, me } = reply;
  return account === null || account.set === null || account.set.profile.id === me.account
    ? reply
    : null;
}

/** Every op row an answer to a sync brings, those of its conflicts too. */
export const rowsIn = ({ ops, results }: SyncReply): unknown[] => [
  ...ops,
  ...results.flatMap((result) =>
    result.status === 409 && result.code === 'conflict'
      ? [...(result.head === null ? [] : [result.head]), ...result.since]
      : [],
  ),
];

/** Reads a page of a load. */
export function readPage(body: unknown): Read<BootstrapReply> {
  if (!isPage(body)) return 'broken';
  const page = body as BootstrapReply;
  return canRead(rowsOn(page)) ? { ok: page } : 'newer';
}

/** Reads a page of older ops. */
export function readHistory(body: unknown): Read<HistoryReply> {
  if (!isHistory(body)) return 'broken';
  const page = body as HistoryReply;
  return canRead(page.ops) ? { ok: page } : 'newer';
}
