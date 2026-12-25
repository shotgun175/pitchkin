import { reviewList, type Identity, type LocalStore, type OutboxItem } from '../sync';
import { isWaitingFor } from '../sync/outbox';

/** Where their ids are, on which a wipe has its eye too. */
const KEY = 'gave_up';

/** What was given up for a request to come in of which nobody knows yet whether it worked. */
type Note = {
  ids: readonly string[];
  /** Who was here when it was sent. */
  before: Identity | null;
  /** Says that the server named the same account as before, so that nobody will ever know. */
  isHeld: boolean;
};

/** Both kinds: those that go in any case, and those that go if a request worked. */
type State = { sure: readonly string[]; note: Note | null };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const textsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id) => typeof id === 'string') : [];

/** Reads who was here; what is not from here counts as nobody, after whom any answer settles it. */
function identityOf(value: unknown): Identity | null {
  if (!isObject(value) || typeof value['tag'] !== 'string') return null;
  const { tag, account } = value;
  return { tag, account: typeof account === 'string' ? account : null };
}

/** Reads what the phone remembers. */
function stored(): State {
  let kept: unknown = null;
  try {
    kept = JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    // Whatever stands there is not from here.
  }
  if (!isObject(kept)) return { sure: [], note: null };
  const { note } = kept;
  return {
    sure: textsOf(kept['sure']),
    note: isObject(note)
      ? {
          ids: textsOf(note['ids']),
          before: identityOf(note['before']),
          isHeld: note['isHeld'] === true,
        }
      : null,
  };
}

/**
 * The changes that a person gave up to come in, until they are deleted. Their ids stay on the phone, so that
 * no tab and no later start sends one of them when the store did not take the deletion, or when the answer
 * to the request was lost and only the server knows whether it worked.
 */
export class GaveUp {
  /** What this page knows by itself, for as long as the phone has no room to remember it. */
  private own: State | null = null;

  /** Those that go in any case. */
  get ids(): readonly string[] {
    return this.state.sure;
  }
  /** Those that stay unsent although the server has answered, because its answer settled nothing. */
  get held(): readonly string[] {
    const { note } = this.state;
    return note?.isHeld === true ? note.ids : [];
  }
  /** All that may not be sent now. */
  get all(): readonly string[] {
    const { sure, note } = this.state;
    return [...sure, ...(note?.ids ?? [])];
  }

  /**
   * Takes note of them before the request leaves for which they are given up. The last choice counts, also
   * one to give up nothing: the note of an earlier request without an answer goes.
   *
   * @param ids Their ids.
   * @param before Who is here now.
   * @returns What puts the earlier note back, for a request that was refused.
   */
  ask(ids: readonly string[], before: Identity | null): () => void {
    const { sure, note } = this.state;
    if (ids.length === 0 && note === null) return () => undefined;
    // The earlier request may be the one that worked, so it counts who was here before that.
    const next = { ids, before: note === null ? before : note.before, isHeld: false };
    this.keep({ sure, note: ids.length === 0 ? null : next });
    return () => this.keep({ sure: this.state.sure, note });
  }

  /**
   * Forgets what only this page knows of an open request, because somebody came in with another one in
   * another tab. What the phone remembers that tab has replaced itself.
   */
  yield(): void {
    if (this.own !== null) this.own = { ...this.own, note: null };
  }

  /** Takes note that the person came in with the request that was noted last: what it gave up goes. */
  settle(): void {
    if (this.state.note !== null) this.keep({ sure: this.all, note: null });
  }

  /**
   * Takes note of who the server says is here, which tells whether a request without an answer worked.
   *
   * - Nobody: it did not, or the phone cannot use it, and the changes wait as before.
   * - Somebody else than before: it did.
   * - The same guest: they did not sign in. If they joined under another name, what they made under the
   *   last one is not theirs any more, and that goes.
   * - The same account: that proves nothing. The changes are neither sent nor deleted.
   */
  async hear(store: LocalStore, me: Identity | null): Promise<void> {
    const { sure, note } = this.state;
    if (note === null) return;
    const { ids, before } = note;
    if (me === null) this.keep({ sure, note: null });
    else if (before?.tag !== me.tag || before.account !== me.account) this.settle();
    else {
      const { mine, nobodys } = await reviewList(store);
      // What the client took their name off is nobody's now, and so it stays.
      const isLeft = ({ reason }: OutboxItem): boolean => reason === 'identity';
      const left = new Set((await store.outbox()).filter(isLeft).map(({ id }) => id));
      const waiting = [...mine.map(({ id }) => id), ...nobodys.ids];
      const theirs = new Set(waiting.filter((id) => !left.has(id)));
      const gone = ids.filter((id) => !theirs.has(id));
      const rest = ids.filter((id) => theirs.has(id));
      const isOpen = me.account !== null && rest.length > 0;
      this.keep({
        sure: [...sure, ...gone],
        note: isOpen ? { ids: rest, before, isHeld: true } : null,
      });
    }
  }

  /**
   * Deletes those that go in any case, and whatever needs them. Nobody was asked about the latter, which may
   * have been typed since, so they are counted as not sent. The caller holds the lock of the queue.
   */
  async drop(store: LocalStore): Promise<void> {
    const { ids } = this;
    const items = await store.outbox();
    const gone = items.filter(({ id }) => ids.includes(id));
    const chosen = gone.length;
    for (let before = -1; before !== gone.length;) {
      before = gone.length;
      for (const item of items)
        if (!gone.includes(item) && isWaitingFor(item, [...gone, item])) gone.push(item);
    }
    if (gone.length > 0) {
      const discarded = (await store.meta()).discarded + gone.length - chosen;
      await store.commit({ outboxDel: gone.map(({ id }) => id), meta: { discarded } });
    }
    this.keep({ sure: [], note: this.state.note });
  }

  /** What this page and the phone know. */
  private get state(): State {
    const { sure, note } = stored();
    const { own } = this;
    if (own === null) return { sure, note };
    return { sure: [...new Set([...own.sure, ...sure])], note: own.note };
  }

  /** Remembers it, on the phone if there is room. */
  private keep(state: State): void {
    this.own = null;
    if (state.sure.length === 0 && state.note === null) {
      localStorage.removeItem(KEY);
      return;
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      // This page knows it for as long as it is open.
      this.own = state;
    }
  }
}
