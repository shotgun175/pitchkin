// What a guest typed that was not sent before their session ended. Only the link of the group, and the name
// they had there, brings it on its way.
import { isObject } from '@pitchkin/engine';
import { t } from '../i18n/index.svelte.ts';
import { withoutTurns } from '../i18n/format.ts';
import type { OutboxItem } from '../sync';

/** The changes that a guest made in one group under one name, in the order they were made. */
export type Kept = { g: string; seat: string; items: OutboxItem[] };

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

/** Says in one line what a change is. */
function describe({ op }: OutboxItem): string {
  if (op.k === 'seat.add') {
    const name = lineOf(op.s, 'name');
    if (name !== null) return t('kept.text.person', { name });
  }
  if (op.k === 'expense.put') {
    const name = lineOf(op.s, 'd');
    if (name !== null) return t('kept.text.bill', { name });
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
 * @param seatName The name they were made under; null when nobody knows it any more.
 * @param group The name of the group; null when nobody knows it any more.
 */
export function keptText(k: Kept, seatName: string | null, group: string | null): string {
  const of = group === null ? t('groups.nameless') : { raw: group };
  const head =
    seatName === null
      ? t('kept.text.group', { group: of })
      : t('kept.text.group_as', { group: of, name: { raw: seatName } });
  // The signs around a name that hold its direction are for the screen, not for a chat.
  return [head, ...k.items.map(describe)].map(withoutTurns).join('\n');
}
