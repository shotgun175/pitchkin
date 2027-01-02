// The way from one screen to another that nobody chose on the screen itself, such as a tap on a notice of the
// phone. A screen may hold what is not saved, and then the person is asked first.
import { linkPath, opened, type Link } from './links';
import { isAt } from './page';
import { hold, isHeld, type HoldReason } from './update.svelte';

/** What keeps the page from loading again would be lost with its screen as well. */
const HOLDS: readonly HoldReason[] = ['typing', 'codes', 'signup', 'session'];

/** Where somebody goes who joins a group and has not decided yet. */
const BESIDE = ['/signin', '/privacy', '/help/safety'];

/**
 * Goes to a path; what it gives settles when the screen is there. With `isInstead` the way back leads past the
 * screen that is left.
 */
export type Go = (path: string, isInstead?: true) => unknown;

/** Leaves a screen, at once or when the person agrees. */
export class Leave {
  private go: Go = () => undefined;
  /** Says that the router has shown a screen; before that it goes nowhere. */
  private isRouted = false;
  /** Where the last tap leads that came before that. */
  private early: string | null = null;
  private wanted = $state<string | null>(null);
  /** Lets a new version load the page again, which would forget the question. */
  private letGo: (() => void) | null = null;
  /** Counts the ways that it is taking now. */
  private going = 0;

  /**
   * Takes how to go to a path, which only the router knows.
   *
   * @param go Goes there.
   */
  start(go: Go): void {
    this.go = go;
  }

  /** Says that the person is being asked whether to leave. */
  get asks(): boolean {
    return this.wanted !== null;
  }

  /** Says that it is on its way to another screen, about which nobody has to be asked any more. */
  get isGoing(): boolean {
    return this.going > 0;
  }

  /** Goes to a path of the app, unless the screen holds something that would be lost: then it asks. */
  to(path: string): void {
    if (!this.isRouted) {
      this.early = path;
      return;
    }
    // The last tap counts, also when it leads to where the person is.
    if (isAt(path)) this.stay();
    // The secret of an invite is in no address any more, so nothing leads back to its screen. The link of a
    // group is lost as well, but nobody has done anything with it until something is held.
    else if (this.asks || opened.link?.kind === 'invite' || HOLDS.some(isHeld)) {
      this.ask(path);
    } else void this.follow(path);
  }

  /**
   * Asks before a way that the browser was about to take, such as the way back. It has been stopped already,
   * whatever the address says at this moment.
   */
  ask(path: string): void {
    this.letGo ??= hold('leaving');
    this.wanted = path;
  }

  /** Opens a link that the person gave to the app, which is what they want now: nothing is asked. */
  open(link: Link): void {
    this.stay();
    opened.put(link);
    void this.follow(linkPath(link));
  }

  /** Goes on from a screen that has done what it is for, so that there is nothing to ask and no way back to it. */
  done(path: string): void {
    this.stay();
    // A link that is open has done its work too, such as an invite, unless this leads back to its screen.
    if (opened.link !== null && linkPath(opened.link) !== path) opened.clear();
    void this.follow(path, true);
  }

  /** Goes, because the person agreed. A link that is open is given up with its screen, unless it is what they want. */
  agree(): void {
    const { wanted } = this;
    this.stay();
    if (wanted === null) return;
    if (opened.link === null || linkPath(opened.link) !== wanted) opened.clear();
    void this.follow(wanted);
  }

  /** Stays, and forgets where it would have led. */
  stay(): void {
    this.wanted = null;
    this.letGo?.();
    this.letGo = null;
  }

  /** Takes note that the router has shown a screen: the one that somebody was asked about is gone. */
  arrived(): void {
    this.stay();
    this.dropLink();
    this.isRouted = true;
    const { early } = this;
    this.early = null;
    if (early !== null) this.to(early);
  }

  /**
   * Forgets the link of a group that was left for another screen, so that its secret is nowhere any more.
   * From the pages that the screen for joining leads to the person comes back to it.
   */
  private dropLink(): void {
    const { link } = opened;
    if (link?.kind === 'group' && ![linkPath(link), ...BESIDE].some(isAt)) opened.clear();
  }

  /** Goes to a path. Until its screen is there no new version loads the page again at the old one. */
  private async follow(path: string, ...how: [] | [true]): Promise<void> {
    const letGo = hold('leaving');
    this.going += 1;
    try {
      await this.go(path, ...how);
    } finally {
      this.going -= 1;
      letGo();
    }
  }
}

/** The way out of the screens of this page. */
export const leave = new Leave();
