import {
  dropQueued,
  outboxStatus,
  reviewList,
  type Dropped,
  type LocalStore,
  type OutboxItem,
  type ReviewList,
} from '../sync';

/** What the app says of the changes that are only on this phone. */
export type Unsent = ReturnType<typeof outboxStatus> & {
  /** Those that nobody who is here now can send: they wait for a sign-in, or for their group to be back. */
  kept: number;
  /** How many of those a guest made. */
  keptGuest: number;
  /** Those of which nobody can say who made them. */
  nobodys: { count: number; oldest: number | null };
};

/**
 * Counts them. Each change is in one of the numbers.
 *
 * @param review The queue as it may be shown.
 * @param items The whole queue.
 * @param isIn Whether somebody is here.
 * @param now The time.
 */
export function unsentOf(
  review: ReviewList,
  items: readonly OutboxItem[],
  isIn: boolean,
  now: number,
): Unsent {
  const mine = new Set(review.mine.map(({ id }) => id));
  const others = items.filter(({ id }) => !mine.has(id));
  const isNobodys = ({ reason }: OutboxItem): boolean => reason === 'identity';
  // With somebody here the rest is certainly another person's, which the next round gives up.
  const listed = new Set(review.nobodys.ids);
  const kept = others.filter((item) => !isNobodys(item) && (!isIn || listed.has(item.id)));
  const nobodys = others.filter(isNobodys);
  const { oldest } = outboxStatus(
    nobodys.map((item) => ({ ...item, reason: null })),
    now,
  );
  return {
    ...outboxStatus(review.mine, now),
    kept: kept.length,
    keptGuest: kept.filter(({ by }) => by.account === null).length,
    nobodys: { count: nobodys.length, oldest },
  };
}

/** What taking a change back did; `unsure` says how many of them may have been sent already. */
export type Taken = Dropped & { unsure: number };

/** Takes a change out of the queue, and whatever needs it. The caller holds both locks. */
export async function dropItem(store: LocalStore, id: string): Promise<Taken> {
  const items = await store.outbox();
  const dropped = await dropQueued(store, id);
  // The server has answered for one that was refused: it did not land.
  const waited = new Set(items.filter(({ reason }) => reason === null).map((item) => item.id));
  return { ...dropped, unsure: dropped.mayHaveLanded.filter((each) => waited.has(each)).length };
}

/** Takes out all of which nobody can say who made it, and says how many changes went. The same holds. */
export async function dropNobodys(store: LocalStore): Promise<number> {
  const { nobodys } = await reviewList(store);
  const items = await store.outbox();
  const theirs = new Set(items.filter(({ reason }) => reason === 'identity').map(({ id }) => id));
  let sum = 0;
  for (const id of nobodys.ids) if (theirs.has(id)) sum += (await dropQueued(store, id)).dropped;
  return sum;
}
