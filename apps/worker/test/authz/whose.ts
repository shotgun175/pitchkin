import { GROUP_COUNTERS } from '../../src/limits';
import type { Dump } from '../helpers/db';
import { isLive, type Actor } from './actors';
import type { Change } from './ledger';
import type { Expect, MatrixRow, Word } from './matrix';
import { NEW_GROUP, type Sent } from './requests';
import type { Person, Place, World } from './world';

/** A half of a row: whose group its request is about. */
export type Half = 'own' | 'other';

/** One check: a row for one actor, the request it made, and the group of it. */
export type Checked = {
  world: World;
  /** The ledger right before the request. */
  before: Dump;
  row: MatrixRow;
  half: Half;
  actor: Actor;
  expected: Expect;
  sent: Sent;
  place: Place;
  g: string;
};

/**
 * Whose row a word in the matrix is about: the caller's own, or of whom the request signs in; one of the
 * group that the request names, with its guests and their phones; the invite that the request holds and
 * whoever made it; or an alert to the owner.
 */
export type Whose = 'caller' | 'group' | 'invite' | 'owner';

type Row = Record<string, unknown>;
const rowOf = ({ before, after }: Change): Row => after ?? before ?? {};

/** Who sends a request, when their session is alive. */
const callerOf = ({ world, actor }: Checked): Person | null =>
  isLive(actor) ? world.people[actor] : null;

/** Says for each of them whether a changed row is theirs. */
const IS_OF: Record<Whose, (change: Change, checked: Checked) => boolean> = {
  caller: (change, checked) => {
    const [row, own] = [rowOf(change), callerOf(checked)];
    if (change.table === 'devices') return own !== null && row['id'] === own.device;
    const account = row[change.table === 'accounts' ? 'id' : 'account_id'] ?? null;
    return account !== null && [own?.account, checked.sent.as?.account].includes(String(account));
  },
  group: (change, { before, g }) => {
    const row = rowOf(change);
    if (change.table === 'groups') return row['id'] === g;
    if (change.table !== 'devices') return row['group_id'] === g;
    // The phone of an account belongs to the account, also where it has a place by the link.
    const isIn = ({ device_id, group_id }: Row): boolean =>
      device_id === row['id'] && group_id === g;
    return row['account_id'] === null && before.guest_grants.some(isIn);
  },
  invite: (change, { before, sent }) => {
    const { invite } = (sent.body ?? {}) as { invite?: { id: string } };
    const held = before.invites.find(({ id }) => id === invite?.id);
    if (held === undefined) return false;
    const row = rowOf(change);
    if (change.table === 'invites') return row['id'] === held['id'];
    return row[change.table === 'accounts' ? 'id' : 'account_id'] === held['created_by'];
  },
  owner: ({ table, after }) =>
    table === 'jobs' && after !== null && String(after['id']).startsWith('owner_alert:'),
};

/** The columns of the caller's own device that a request may move when it only reads. */
const METERS = new Set(['rows_day', 'rows_n', 'last_seen_at', 'expires_at']);

/** Says whether a change only counts or measures, which reads and refusals may do. */
const isMeter = ({ table, columns }: Change): boolean =>
  table === 'counters' ||
  table === 'usage_daily' ||
  (table === 'devices' && columns.length > 0 && columns.every((column) => METERS.has(column)));

/** Says whether a counter of this name holds the id of a group. */
const isGroupCounter = (name: string): name is (typeof GROUP_COUNTERS)[number] =>
  (GROUP_COUNTERS as readonly string[]).includes(name);

/**
 * Says whether a counter is one that a request may take from: one of the caller, of whom it signs in, one
 * that the request names, or, when it is granted, one of the group it is about. Nobody uses up what others
 * may do in a day, and a stranger nothing of a group.
 */
function isCounterOf(bucket: string, checked: Checked): boolean {
  const { expected, sent, g, before } = checked;
  if (sent.counts?.includes(bucket) === true) return true;
  const own = callerOf(checked);
  const mine = [own?.device, own?.account, sent.as?.account, sent.as?.subject];
  const [name = '', first = '', ...more] = bucket.split(':');
  if (!isGroupCounter(name)) return more.length === 0 && mine.includes(first);
  if (expected !== 'ok' || first !== g) return false;
  const group = before.groups.find(({ id }) => id === g);
  const [last] = more;
  switch (name) {
    case 'join':
    case 'newjoin':
      return last === String(group?.['join_epoch']);
    case 'rejoin':
    case 'bootstrap':
      return own !== null && last === own.device;
    case 'reset_watch':
      return last === undefined;
  }
}

/** Says whether a job is about a group, or about an account that may be written to. */
function isJobOf(job: Row, g: string, mine: (id: unknown) => boolean): boolean {
  const [kind, about] = String(job['id']).split(':');
  if (kind === 'purge_group') return about === g && job['group_id'] === g;
  return kind === 'alert' && mine(about);
}

/** Says whether a change of an account is one that no request makes. */
const isRise = (columns: readonly string[]): boolean =>
  columns.includes('role') || columns.includes('status');

/**
 * Says whether a request may make a change without a word in its row. A refused one may only count. A
 * granted one that reads may move the meters of its own device. One that writes may write to the group it
 * is about, to the caller's own device and account, to those of whom it signs in, and to new ones.
 */
function isAllowed(change: Change, checked: Checked): boolean {
  const { table, before, columns } = change;
  const { expected, sent, g, before: old } = checked;
  const row = rowOf(change);
  if (table === 'counters') return isCounterOf(String(row['bucket']), checked);
  if (table === 'usage_daily') return true;
  if (expected !== 'ok') return false;
  const own = callerOf(checked);
  const isOwnDevice = own !== null && own.device === row['id'];
  if (table === 'devices' && isOwnDevice && isMeter(change)) return true;
  if (sent.writes !== true) return false;

  const isNew = before === null;
  const known = old.accounts.map(({ id }) => id);
  const mine = (id: unknown): boolean =>
    id !== null && (id === sent.as?.account || id === own?.account || !known.includes(id));
  switch (table) {
    case 'groups':
      return row['id'] === g;
    case 'seats':
      // No request gives a name of a group that is there to an account.
      if (isNew && g !== NEW_GROUP && row['account_id'] !== null) return false;
      return row['group_id'] === g && !columns.includes('account_id');
    case 'ops':
    case 'entities':
      return row['group_id'] === g;
    case 'guest_grants': {
      const isNewDevice = !old.devices.some(({ id }) => id === row['device_id']);
      return row['group_id'] === g && (isNewDevice || row['device_id'] === own?.device);
    }
    case 'devices':
      return (isOwnDevice || isNew) && (row['account_id'] === null || mine(row['account_id']));
    case 'accounts':
      return mine(row['id']) && (isNew ? row['role'] === 'member' : !isRise(columns));
    case 'auth_links':
    case 'passkeys':
    case 'recovery_codes':
    case 'account_events':
      return mine(row['account_id']);
    case 'jobs':
      return isJobOf(row, g, mine);
    default:
      return false;
  }
}

/** The words of a row that are about this half of it. */
const wordsOf = ({ row, half }: Checked): Record<string, Word> =>
  Object.fromEntries(
    Object.entries(row.writes ?? {}).filter(([, { only }]) => only === undefined || only === half),
  );

/** What a change is called in a row: its table, or each column of a row that was there. */
const namesOf = ({ table, columns }: Change): string[] =>
  columns.length === 0 ? [table] : columns.map((each) => `${table}.${each}`);

/** Says whether a word is about a meter, which also moves when the sync refuses its op. */
const isMeterWord = (name: string): boolean => METERS.has(name.split('.')[1] ?? '');

/** Says whether a row grants nobody anything about this group, so that its words are about refusals. */
const isAllRefused = ({ row, half }: Checked): boolean =>
  Object.values(row[half] ?? {}).every((answer) => answer !== 'ok');

/**
 * What a request changed that neither its kind nor its row allows, or that is not whose the row says. The
 * words are for whoever is granted something: one who is refused in the same row may only move meters.
 */
export const wrongChanges = (changes: readonly Change[], checked: Checked): string[] =>
  changes
    .filter((change) => !isAllowed(change, checked))
    .flatMap((change) => {
      const words = wordsOf(checked);
      const holds = checked.expected === 'ok' || isAllRefused(checked);
      return namesOf(change)
        .filter((name) => {
          const word = words[name];
          if (word === undefined || !(holds || isMeterWord(name))) return true;
          return !IS_OF[word.whose](change, checked);
        })
        .map((name) =>
          name === 'counters' ? `counters ${String(rowOf(change)['bucket'])}` : name,
        );
    });

/**
 * What a request must have written and did not. What lands writes all that its row says, and nothing where
 * the row says so; a refusal does only in a row that grants nobody anything, such as an alert.
 */
export function missingChanges(changes: readonly Change[], checked: Checked): string[] {
  const { row, half, actor, expected, sent } = checked;
  const made = changes.filter((change) => !isMeter(change));
  const written = new Set(made.flatMap((change) => [change.table, ...namesOf(change)]));
  const missing = (names: readonly string[]): string[] =>
    names.filter((name) => !written.has(name)).map((name) => `nothing in ${name}`);
  const words = Object.keys(wordsOf(checked)).filter((name) => !isMeterWord(name));
  if (expected !== 'ok') return isAllRefused(checked) ? missing(words) : [];
  if (sent.writes !== true) return [];
  const lands = row.lands?.[half][actor];
  if (lands === undefined) return ['the row does not say what it writes'];
  if (lands.length === 0) return made.map(({ table }) => `something in ${table}`);
  return missing([...lands, ...words]);
}
