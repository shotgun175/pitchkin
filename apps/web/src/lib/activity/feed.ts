// What the screen Activity says of the changes in the groups and of the account, as plain functions. What a
// person typed is only ever an argument of a text, marked as such.
import type { AccountEvent, AccountEventKind, OpRecord } from '@pitchkin/engine';
import type { Args } from '../i18n/format';
import type { MessageKey } from '../i18n/locale';

/** One line of the feed; `g` is its group, and null when it is about the account. */
export type FeedLine = { id: string; at: number; key: MessageKey; args: Args; g: string | null };

/** Says what a line is about, before it gets its place. */
type Told = Pick<FeedLine, 'key' | 'args'>;

/** Where each list keeps its lines apart from the others. */
const place = (list: string, seq: number): string => `${list}:${String(seq).padStart(16, '0')}`;

/** Reads a text of a row; null for whatever else stands there, or for one that shows nothing. */
function textOf(from: Record<string, unknown> | null, field: string): string | null {
  const value = from?.[field];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** Names somebody, or says that nobody knows who it is. */
const named = (name: string | null): Args =>
  name === null ? { named: 'other', name: '' } : { named: 'yes', name: { raw: name } };

/** Says who left a group with a phone, by what ended their place in it. */
// i18n-lint key: told() gives each of them named, name and group, and feed.test.ts writes them out
const SIGNED_OUT = {
  member: 'feed.device.signout_member',
  owner: 'feed.device.signout_owner',
  claim: 'feed.device.signout_claim',
  self: 'feed.device.signout_self',
} as const satisfies Record<string, MessageKey>;

/** Reads one row of a group. Null when another row beside it tells the same. */
function told(op: OpRecord, names: ReadonlyMap<string, string>, title: string): Told | null {
  const { kind, seq, state, patch, actor_kind: how, actor_seat_id: actor, entity_id: entity } = op;
  const group = { raw: title };
  const nameOf = (seat: string | null): string | null =>
    textOf({ name: seat === null ? null : names.get(seat) }, 'name');
  const who = nameOf(actor);
  const by =
    how === 'system' ? 'system' : who === null ? 'nobody' : how === 'guest' ? how : 'other';
  const doer = { by, who: { raw: who ?? '' } };
  const isOwn = actor === entity;
  switch (kind) {
    case 'group.create':
      return { key: 'feed.group.create', args: { ...doer, group } };
    case 'group.set': {
      const name = textOf(patch, 'name');
      if (name === null) break;
      return { key: 'feed.group.set', args: { ...doer, name: { raw: name } } };
    }
    case 'group.delete':
      if (textOf(state, 'why') !== null) return { key: 'feed.group.dormant', args: { group } };
      return { key: 'feed.group.delete', args: { ...doer, group } };
    case 'group.restore':
      return { key: 'feed.group.restore', args: { ...doer, group } };
    case 'seat.add': {
      // Whoever makes a group is its first name, and a guest who joins with a new one has a line for that.
      if (isOwn && (seq === 2 || how === 'guest')) return null;
      if (isOwn) return { key: 'feed.device.join', args: { ...doer, group } };
      const name = nameOf(entity) ?? textOf(state, 'name');
      return { key: 'feed.seat.add', args: { ...doer, ...named(name), group } };
    }
    case 'seat.set': {
      const name = textOf(patch, 'name');
      if (name === null) break;
      return { key: 'feed.seat.set', args: { ...doer, name: { raw: name }, group } };
    }
    case 'seat.claim':
      if (isOwn && seq === 3) return null;
      return {
        key: 'feed.seat.claim',
        args: { ...named(nameOf(entity) ?? textOf(state, 'name')), group },
      };
    case 'device.join':
      return { key: 'feed.device.join', args: { ...doer, group } };
    case 'device.signout': {
      const end = textOf(state, 'by');
      if (end === null || !Object.hasOwn(SIGNED_OUT, end)) break;
      const key = SIGNED_OUT[end as keyof typeof SIGNED_OUT];
      return { key, args: { ...doer, ...named(nameOf(textOf(state, 's'))), group } };
    }
    case 'link.set':
      if (state['on'] === 1) return { key: 'feed.link.on', args: { ...doer, group } };
      if (state['on'] === 0) return { key: 'feed.link.off', args: { ...doer, group } };
      break;
    case 'link.reset': {
      const { ended } = state;
      if (typeof ended !== 'number') break;
      return { key: 'feed.link.reset', args: { ...doer, group, ended } };
    }
    default:
  }
  return { key: 'feed.other', args: { group } };
}

/**
 * Says what happened in a group. A new kind of change gets its words in `told`; until then it is one that
 * happened.
 *
 * @param ops The rows of the group, in any order.
 * @param names The names of its people, by the id of the seat.
 * @param group What the group is called.
 */
export function groupLines(
  ops: OpRecord[],
  names: ReadonlyMap<string, string>,
  group: string,
): FeedLine[] {
  return ops.flatMap((op): FeedLine[] => {
    const line = told(op, names, group);
    const { group_id: g, seq, created_at: at } = op;
    return line === null ? [] : [{ id: place(g, seq), at, ...line, g }];
  });
}

/** What an event of the account needs beside its kind: the phone, a group, or nothing. */
type Needs = 'phone' | 'group' | 'nothing';
/** The words of each kind of event, with what they need. */
const ACCOUNT = {
  'device.signin': ['feed.account.device.signin', 'phone'],
  'device.signout': ['feed.account.device.signout', 'phone'],
  'devices.signout_all': ['feed.account.devices.signout_all', 'phone'],
  'invite.made': ['feed.account.invite.made', 'nothing'],
  'invite.used': ['feed.account.invite.used', 'nothing'],
  'password.changed': ['feed.account.password.changed', 'phone'],
  'codes.regenerated': ['feed.account.codes.regenerated', 'phone'],
  'code.used': ['feed.account.code.used', 'phone'],
  'passkey.added': ['feed.account.passkey.added', 'phone'],
  'passkey.removed': ['feed.account.passkey.removed', 'phone'],
  'passkey.refused': ['feed.account.passkey.refused', 'phone'],
  'email.changed': ['feed.account.email.changed', 'phone'],
  'email.removed': ['feed.account.email.removed', 'phone'],
  'email.revealed': ['feed.account.email.revealed', 'nothing'],
  merge: ['feed.account.merge', 'phone'],
  blocked: ['feed.account.blocked', 'nothing'],
  unblocked: ['feed.account.unblocked', 'nothing'],
  'group.left': ['feed.account.group.left', 'group'],
  'group.removed': ['feed.account.group.removed', 'group'],
  'group.purged': ['feed.account.group.purged', 'group'],
  'profile.changed': ['feed.account.profile.changed', 'phone'],
  deactivated: ['feed.account.deactivated', 'phone'],
  reactivated: ['feed.account.reactivated', 'nothing'],
  'delete.started': ['feed.account.delete.started', 'phone'],
} as const satisfies Record<AccountEventKind, readonly [MessageKey, Needs]>;

/**
 * Says what happened to the account.
 *
 * @param events Its events. Their payload is whatever the server wrote, so each field is looked at first.
 * @param groups The names of the groups that the phone knows, by their id.
 */
export function accountLines(
  events: AccountEvent[],
  groups: ReadonlyMap<string, string> = new Map(),
): FeedLine[] {
  return events.map(({ seq, kind, payload, at }) => {
    const line = { id: place('account', seq), at, g: null };
    if (!Object.hasOwn(ACCOUNT, kind)) return { ...line, key: 'feed.account.other', args: {} };
    const [key, needs] = ACCOUNT[kind];
    if (needs === 'nothing') return { ...line, key, args: {} };
    const text =
      needs === 'phone'
        ? textOf(payload, 'l')
        : textOf({ name: groups.get(textOf(payload, 'g') ?? '') }, 'name');
    const about = { raw: text ?? '' };
    const known = text === null ? 'other' : 'yes';
    const args = needs === 'phone' ? { known, device: about } : { known, group: about };
    return { ...line, key, args };
  });
}

/** Puts lists together, the newest line first. Of two from one moment the one with the greater id is newer. */
export function mergeFeed(...lists: FeedLine[][]): FeedLine[] {
  return lists.flat().sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}
