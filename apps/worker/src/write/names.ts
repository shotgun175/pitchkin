import type { GroupLinkRow, SeatRow } from '@pitchkin/db';

/** A name that is in use, as far as a join and a peek look at it. */
export type ActiveName = Pick<SeatRow, 'id' | 'name' | 'account_id'>;

/** A group as it was when its names were read. */
type Moment = Pick<GroupLinkRow, 'id' | 'head_seq' | 'link_epoch' | 'epoch'>;

/** How long the names of a group are kept, in milliseconds, and of how many groups. */
const KEPT_MS = 30_000;
const MOST_GROUPS = 100;

/**
 * The names in use of the groups that somebody looked at lately, kept in the memory of the isolate, so
 * that whoever sends the same link again and again costs a few rows each time and not all the names.
 *
 * They are kept under what the group's row says each time anew. Whatever is written to a group moves
 * its head, a name that is claimed too; a reset moves the link's epoch, and a restored copy of the
 * database the group's. So names that are no longer right are never found. Nothing here says who may
 * see them: only a request whose link was just compared may ask, and no secret is kept.
 */
export class KeptNames {
  readonly #groups = new Map<string, { at: string; until: number; names: readonly ActiveName[] }>();

  /** The names of a group, when they were read for the group as it is now. */
  of(group: Moment, now: number): readonly ActiveName[] | null {
    const kept = this.#groups.get(group.id);
    return kept !== undefined && kept.at === momentOf(group) && now < kept.until
      ? kept.names
      : null;
  }

  /** Keeps the names of a group. Of too many groups, the one that was kept first goes. */
  keep(group: Moment, now: number, names: readonly ActiveName[]): void {
    this.#groups.delete(group.id);
    this.#groups.set(group.id, { at: momentOf(group), until: now + KEPT_MS, names });
    const [first] = this.#groups.keys();
    if (this.#groups.size > MOST_GROUPS && first !== undefined) this.#groups.delete(first);
  }
}

/** What moves when anything of a group changes. */
const momentOf = ({ head_seq, link_epoch, epoch }: Moment): string =>
  `${head_seq}/${link_epoch}/${epoch}`;
