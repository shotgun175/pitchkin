import { dropQueued, type LocalStore } from '../sync';

/** Where their ids are, on which a wipe has its eye too. */
const KEY = 'gave_up';

/**
 * The changes that a person gave up to come in, until they are deleted. Their ids stay on the phone, so that
 * no tab and no later start sends one of them when the store did not take the deletion.
 */
export class GaveUp {
  /** What this page knows by itself, on a phone that has no room to remember it. */
  private own: string[] = [];

  /** Their ids. */
  get ids(): readonly string[] {
    let kept: unknown = null;
    try {
      kept = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    } catch {
      // Whatever stands there is not from here.
    }
    const texts = Array.isArray(kept) ? kept.filter((id) => typeof id === 'string') : [];
    return [...new Set([...this.own, ...texts])];
  }

  /** Takes note of more of them. */
  add(ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.own = [...new Set([...this.ids, ...ids])];
    try {
      localStorage.setItem(KEY, JSON.stringify(this.own));
    } catch {
      // This page knows them for as long as it is open.
    }
  }

  /** Deletes them, and whatever needs them. The caller holds the lock of the queue. */
  async drop(store: LocalStore): Promise<void> {
    for (const id of this.ids) await dropQueued(store, id);
    this.own = [];
    localStorage.removeItem(KEY);
  }
}
