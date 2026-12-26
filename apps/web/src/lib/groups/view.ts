// What the screens of one group show, read in one go, and the words for what went wrong with it.
import { CURRENCY_EXPONENTS, type GoneReason, type SeatView } from '@pitchkin/engine';
import type { MessageKey } from '../i18n/index.svelte.ts';
import {
  dependentsOf,
  reviewList,
  viewGroup,
  type GroupView,
  type LocalStore,
  type OutboxItem,
  type OutboxReason,
} from '../sync';
import { skeleton } from './names';
import type { GroupKind } from './ops';

/** Why the server refused a change. */
export type Refusal = Exclude<OutboxReason, null>;

/** One group as its screens need it. */
export type GroupRead = {
  /** The group; null when neither the phone nor its queue has it. */
  view: GroupView | null;
  /** Says that something of it waits to be sent, or that the server refused something. */
  mark: 'waiting' | 'refused' | null;
  /** How many other changes cannot land without each of its changes, by the id of the change. */
  goWith: ReadonlyMap<string, number>;
  /** When somebody was added, for people whose names look alike; null where the phone does not know. */
  added: ReadonlyMap<string, number | null>;
  /**
   * What whoever is here made in a group that is not on the phone, and what that says of how it left. It
   * holds ids alone: what is in them is not told without the group. `unsure` says how many of them the server
   * may have taken all the same: they were sent, and the group left before an answer came.
   */
  kept: { ids: string[]; unsure: number; why: GoneReason | null };
};

/** A group of which nothing is known. */
export const NO_GROUP: GroupRead = {
  view: null,
  mark: null,
  goWith: new Map(),
  added: new Map(),
  kept: { ids: [], unsure: 0, why: null },
};

/** The sentence for each way that a group can leave a phone. */
const GONE: Readonly<Record<GoneReason, MessageKey>> = {
  // i18n-lint key: the screen gives every one of them the name of the group
  signed_out: 'groups.gone.signed_out',
  link_reset: 'groups.gone.link_reset',
  // i18n-lint key: the screen gives every one of them the name of the group
  removed: 'groups.gone.removed',
  // i18n-lint key: the screen gives every one of them the name of the group
  claimed: 'groups.gone.claimed',
  // i18n-lint key: the screen gives every one of them the name of the group
  purged: 'groups.gone.purged',
  unknown: 'groups.gone.unknown',
};
const isGone = (reason: OutboxReason): reason is GoneReason =>
  reason !== null && Object.hasOwn(GONE, reason);

const isActive = ({ st }: SeatView): boolean => st === 'active';

/** Finds when each of the people was added whose name could be taken for that of another. */
async function daysOf(
  store: LocalStore,
  { id: g, seats }: GroupView,
  items: readonly OutboxItem[],
): Promise<GroupRead['added']> {
  const alike = new Map<string, SeatView[]>();
  for (const seat of seats.filter(isActive)) {
    const key = skeleton(seat.name);
    alike.set(key, [...(alike.get(key) ?? []), seat]);
  }
  const days = new Map<string, number | null>();
  for (const { id } of [...alike.values()].filter(({ length }) => length > 1).flat()) {
    const queued = items.find(({ op }) => op.k === 'seat.add' && op.e === id);
    const added = (await store.opsOf(g, id)).find(({ kind }) => kind === 'seat.add');
    days.set(id, added?.created_at ?? queued?.queuedAt ?? null);
  }
  return days;
}

/** Reads one group. All of it comes from one transaction when the caller opens one. */
export async function readGroup(store: LocalStore, id: string): Promise<GroupRead> {
  const [view, { mine, nobodys }, queue, { identity }] = await Promise.all([
    viewGroup(store, id),
    reviewList(store),
    store.outbox(),
    store.meta(),
  ]);
  const items = mine.filter(({ g }) => g === id);
  if (view === null) {
    // What a guest made there is nobody's until the group is back, and still theirs to hear of.
    const theirs = new Set(
      identity === null ? [] : [...items.map((item) => item.id), ...nobodys.ids],
    );
    const kept = queue.filter(
      (item) => item.g === id && theirs.has(item.id) && item.reason !== 'identity',
    );
    const why = kept.map(({ reason }) => reason).find(isGone) ?? null;
    // Every other reason is the server's answer to that very change.
    const isUnsure = ({ tries, reason }: OutboxItem): boolean =>
      tries > 0 && (reason === null || isGone(reason));
    const unsure = kept.filter(isUnsure).length;
    return { ...NO_GROUP, kept: { ids: kept.map((item) => item.id), unsure, why } };
  }
  const isRefused = items.some(({ reason }) => reason !== null);
  return {
    ...NO_GROUP,
    view,
    mark: isRefused ? 'refused' : items.length > 0 ? 'waiting' : null,
    goWith: new Map(items.map((item) => [item.id, dependentsOf(queue, item.id).length])),
    added: await daysOf(store, view, items),
  };
}

/** One person of a group. */
export type Person = {
  id: string;
  name: string;
  isYou: boolean;
  hasAccount: boolean;
  /** The id of the change that adds them, while it is not in the group yet. */
  item?: string;
  /** Whether that waits to be sent or was refused. */
  mark?: 'waiting' | 'refused';
  /** Why the server refused it; null while it only waits. */
  reason?: Refusal | null;
  /** When they were added, if their name could be taken for that of another; null when nobody knows. */
  added?: number | null;
};

/**
 * Lists the people of a group in the order of their names, whoever is here first. A person who came with a
 * new group has no mark of their own: the group has it.
 *
 * @param read The group.
 * @param locale The language whose alphabet the order follows.
 */
export function peopleOf({ view, added }: GroupRead, locale: string): Person[] {
  if (view === null) return [];
  const { compare } = new Intl.Collator(locale, { numeric: true });
  const people = view.seats.filter(isActive).map(({ item, reason, ...seat }): Person => ({
    id: seat.id,
    name: seat.name,
    isYou: seat.id === view.member.seat,
    hasAccount: Boolean(seat.acct),
    ...(item === undefined || item === view.item
      ? {}
      : {
          item,
          reason: reason ?? null,
          mark: reason === undefined ? ('waiting' as const) : ('refused' as const),
        }),
    ...(added.has(seat.id) ? { added: added.get(seat.id) ?? null } : {}),
  }));
  return people.sort(
    (a, b) =>
      Number(b.isYou) - Number(a.isYou) || compare(a.name, b.name) || (a.id < b.id ? -1 : 1),
  );
}

/** The sentence for each refusal of a change that waited in the queue. */
const REFUSED: Readonly<Record<Refusal, MessageKey>> = {
  seat_cap: 'groups.refused.seat_cap',
  currency_cap: 'groups.refused.currency_cap',
  name_invalid: 'groups.refused.name_invalid',
  group_deleted: 'groups.refused.group_deleted',
  bulk_running: 'groups.refused.busy',
  daily_cap: 'groups.refused.daily_cap',
  forbidden: 'groups.refused.forbidden',
  seat_unknown: 'groups.refused.general',
  seat_inactive: 'groups.refused.general',
  seat_taken: 'groups.refused.general',
  kind_not_supported: 'groups.refused.general',
  file_not_ready: 'groups.refused.general',
  id_taken: 'groups.refused.general',
  group_not_deleted: 'groups.refused.general',
  not_undoable: 'groups.refused.general',
  balance_cap: 'groups.refused.general',
  target_missing: 'groups.refused.general',
  invalid: 'groups.refused.general',
  not_found: 'groups.refused.general',
  conflict: 'groups.refused.general',
  identity: 'groups.refused.general',
  purged: 'groups.refused.general',
  signed_out: 'groups.refused.general',
  link_reset: 'groups.refused.general',
  claimed: 'groups.refused.general',
  removed: 'groups.refused.general',
  unknown: 'groups.refused.general',
};

/**
 * Finds the sentence that says why something could not be added, and what to do.
 *
 * @param reason What the server said.
 * @param account Whether whoever is here has an account, who may have a group with more people.
 */
export const refusalKey = (reason: Refusal, account: boolean): MessageKey =>
  reason === 'seat_cap' && !account ? 'groups.refused.seat_cap_guest' : REFUSED[reason];

/** Finds the sentence that says how a group left this phone. */
export const goneKey = (why: GoneReason): MessageKey => GONE[why];

/** The words for what a group is for, in the order in which a person picks from them. */
export const KINDS: Readonly<Record<GroupKind, MessageKey>> = {
  home: 'groups.kind.home',
  trip: 'groups.kind.trip',
  couple: 'groups.kind.couple',
  other: 'groups.kind.other',
};
/** What is picked before the person does. */
export const FIRST_KIND: GroupKind = 'home';

/** The currency of an account, or another one where the app does not know that one. */
export const currencyOf = (profile: { currency: string } | null): string =>
  profile !== null && CURRENCY_EXPONENTS.has(profile.currency) ? profile.currency : 'USD';
