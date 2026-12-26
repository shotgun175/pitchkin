// What a guest typed that was not sent before their session ended. Only the link of the group, and the name
// they had there, brings it on its way.
import { ExpenseStateSchema, isObject, parseWith } from '@pitchkin/engine';
import { i18n, t } from '../i18n/index.svelte.ts';
import { formatMoney } from '../i18n/intl.ts';
import { withoutTurns } from '../i18n/format.ts';
import { OVER_WHEN_BACK, type OutboxItem } from '../sync';

/** The changes that a guest made in one group under one name, in the order they were made. */
export type Kept = { g: string; seat: string; items: OutboxItem[] };

/**
 * Counts what still goes out when somebody joins under the name, and what the server refused, which stays.
 * How the group left the phone is no refusal: that is over once the group is back.
 */
export function countKept(kept: Kept | undefined): { waiting: number; refused: number } {
  const items = kept?.items ?? [];
  const waiting = items.filter(
    ({ reason }) => reason === null || OVER_WHEN_BACK.has(reason),
  ).length;
  return { waiting, refused: items.length - waiting };
}

/**
 * Finds what guests left in the queue. What an account made is not in it, nor that of which nobody can say
 * who made it: the app has another word for both.
 *
 * @param items The queue.
 * @returns One entry for each group and each name in it.
 */
export function keptGuest(items: readonly OutboxItem[]): Kept[] {
  const all = new Map<string, Kept>();
  for (const item of [...items].sort((a, b) => a.n - b.n)) {
    const { g, by, reason } = item;
    if (by.account !== null || by.tag === null || by.seat === null || reason === 'identity')
      continue;
    const place = `${g}/${by.seat}`;
    const kept = all.get(place) ?? { g, seat: by.seat, items: [] };
    kept.items.push(item);
    all.set(place, kept);
  }
  return [...all.values()];
}

/** Reads a text out of what somebody typed, on one line; null when there is none. */
function lineOf(state: unknown, name: 'name' | 'd' | 'text'): { raw: string } | null {
  const text = isObject(state) ? state[name] : null;
  return typeof text === 'string' ? { raw: text.replace(/\s+/g, ' ').trim() } : null;
}

/** Gives the name of somebody in the group; null when nobody knows it any more. */
type NameOf = (seat: string) => string | null;

/** Says in one line what a bill is: its title, the amount and who paid, as far as that can be told. */
function describeBill(state: unknown, nameOf: NameOf): string | null {
  const name = lineOf(state, 'd');
  if (name === null) return null;
  const read = parseWith(ExpenseStateSchema, state);
  if (!read.ok) return t('kept.text.bill', { name });
  const { tot, cur, pay } = read.value;
  const money = (minor: number): string => formatMoney(BigInt(minor), cur, i18n.region);
  const amount = { raw: money(tot) };
  const names = pay.map(({ s }) => nameOf(s));
  if (names.length === 0 || names.includes(null))
    return t('kept.text.bill_amount', { name, amount });
  const each = pay.map(({ a }, i) => (pay.length === 1 ? names[i] : `${names[i]} ${money(a)}`));
  return t('kept.text.bill_paid', { name, amount, who: { raw: each.join(', ') } });
}

/** Says in one line what a change is. */
function describe({ op }: OutboxItem, nameOf: NameOf): string {
  if (op.k === 'seat.add') {
    const name = lineOf(op.s, 'name');
    if (name !== null) return t('kept.text.person', { name });
  }
  if (op.k === 'expense.put') {
    const text = describeBill(op.s, nameOf);
    if (text !== null) return text;
  }
  if (op.k === 'comment.add') {
    const text = lineOf(op.s, 'text');
    if (text !== null) return t('kept.text.comment', { text });
  }
  return t('kept.text.other');
}

/**
 * Writes what a guest left as a text to copy, so that they can type it again where it cannot be sent. It
 * holds names and no id. Only somebody who opened the link of the group may see it.
 *
 * @param k The changes.
 * @param nameOf Gives the names of those in the group, also of whom the changes were made under.
 * @param group The name of the group; null when nobody knows it any more.
 */
export function keptText(k: Kept, nameOf: NameOf, group: string | null): string {
  const seatName = nameOf(k.seat);
  const of = group === null ? t('groups.nameless') : { raw: group };
  const head =
    seatName === null
      ? t('kept.text.group', { group: of })
      : t('kept.text.group_as', { group: of, name: { raw: seatName } });
  // The signs around a name that hold its direction are for the screen, not for a chat.
  return [head, ...k.items.map((item) => describe(item, nameOf))].map(withoutTurns).join('\n');
}
