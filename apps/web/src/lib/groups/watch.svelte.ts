// One group as a screen follows it: what is on the phone, and when there is nothing more to wait for.
import { untrack } from 'svelte';
import type { App } from '../app/app.svelte.ts';
import { live } from '../app/live.svelte.ts';
import { DEFAULTS, type GoneGroup, type Settings } from '../db/defaults.ts';
import type { GroupView } from '../sync';
import { NO_GROUP, readGroup, type GroupRead } from './view.ts';

/** What the screens of a group need of the app to follow it. */
export type GroupSource = Pick<
  App,
  'store' | 'settings' | 'phase' | 'pending' | 'identity' | 'online' | 'syncNow' | 'heard'
>;

/** What a screen knows of its group. */
export type WatchedGroup = {
  readonly read: GroupRead;
  /** The group; null while it is not on the phone. */
  readonly view: GroupView | null;
  /** The entry of the list of groups that left, when it is on it. */
  readonly entry: GoneGroup | undefined;
  /**
   * `here` when there is a group to show, though maybe not all of it, and `gone` when the phone does not have
   * it. `wait` until the phone can say that: the server has to answer once, if there is a network.
   */
  readonly state: 'wait' | 'here' | 'gone';
  /** Says that all of the group is here. */
  readonly isWhole: boolean;
  /** Says that a round went by that did not bring what is missing, or that the next one has to wait. */
  readonly isTried: boolean;
  /** Says that the group left while the person was typing, so that its last state is still shown. */
  readonly isLeft: boolean;
};

const isAll = ({ view }: GroupRead): boolean =>
  view !== null && view.group !== null && !view.loading;

/**
 * Follows a group for as long as the component lives that calls this while it is made.
 *
 * @param app The app.
 * @param id The id of the group.
 * @param isTyping Whether the screen holds something typed that would be lost with it.
 */
export function watchGroup(app: GroupSource, id: string, isTyping: () => boolean): WatchedGroup {
  // While a sign-out waits there is no database to read, and nobody whose groups these could be.
  const canRead = $derived(app.phase === 'ready' || (app.phase === 'signed_out' && !app.pending));
  const group = $derived.by(() => {
    if (!canRead) return { value: NO_GROUP, ready: true };
    const { store } = app;
    return live(() => store.read((all) => readGroup(all, id)), NO_GROUP);
  });
  const settings = $derived.by(() => {
    if (!canRead) return { value: DEFAULTS, ready: true };
    const { settings: from } = app;
    return live<Settings>(() => from.all(), DEFAULTS);
  });
  /** The group as it was last on the phone. */
  let last: GroupRead | null = null;
  const read = $derived.by(() => {
    const { value } = group;
    if (value.view !== null) last = value;
    return value.view === null && last !== null && isTyping() ? last : value;
  });
  const isReady = $derived(group.ready && settings.ready);
  const entry = $derived(settings.value.goneGroups.find((each) => each.id === id));
  const isWhole = $derived(isAll(read));
  let isTried = $state(false);
  /** Whether the server had its say, or cannot be asked. It stays so, or a link that somebody pastes would go. */
  let isTold = $state(false);
  /** The answers that came before something was missing. */
  let before = untrack(() => app.heard);
  $effect(() => {
    if (isAll(group.value)) {
      isTold = false;
      before = app.heard;
    } else if (isReady && (!app.online || app.heard > before)) isTold = true;
  });

  /** The same again after each news of the database, so that not each of them asks for a round. */
  const isHere = $derived(isAll(group.value));

  // A notice can lead to a group that the phone has not heard of, and a load can have been cut off. One
  // round more is asked for. It comes at once, or when the wait is over that every round leaves behind: two
  // seconds, and up to minutes after one that failed. The screen does not say "Loading" for so long.
  $effect(() => {
    if (!isReady) return;
    if (isHere) {
      isTried = false;
      return;
    }
    if (untrack(() => isTried)) return;
    let isOver = false;
    const heard = untrack(() => app.heard);
    const round = untrack(() => app.syncNow('change'));
    const end = (): void => {
      if (isOver) return;
      isTried = true;
      // A round without an answer leaves only the clock to ask again, half a minute after its wait.
      if (app.heard === heard) void app.syncNow('change');
    };
    void round.then(end, end);
    return () => (isOver = true);
  });

  return {
    get read() {
      return read;
    },
    get view() {
      return read.view;
    },
    get entry() {
      return entry;
    },
    get state() {
      if (read.view !== null) return 'here';
      if (!isReady) return 'wait';
      const isKnown = entry !== undefined || read.kept.ids.length > 0;
      return isKnown || isTold || app.identity === null ? 'gone' : 'wait';
    },
    get isWhole() {
      return isWhole;
    },
    get isTried() {
      return isTried;
    },
    get isLeft() {
      return read.view !== null && group.value.view === null;
    },
  };
}
