// The way from one screen to another that nobody chose on the screen itself, such as a tap on a notice of the
// phone. A screen may hold what is not saved, and then the person is asked first.
import { isAt } from './page';
import { isHeld, type HoldReason } from './update.svelte';

/** What keeps the page from loading again would be lost with its screen as well. */
const HOLDS: readonly HoldReason[] = ['typing', 'codes', 'signup', 'session'];

/** Leaves a screen, at once or when the person agrees. */
export class Leave {
  private go: (path: string) => void = () => undefined;
  private wanted = $state<string | null>(null);

  /** Takes how to go to a path, which only the router knows. */
  start(go: (path: string) => void): void {
    this.go = go;
  }

  /** Says that the person is being asked whether to leave. */
  get asks(): boolean {
    return this.wanted !== null;
  }

  /** Goes to a path of the app, unless the screen holds something that is not saved: then it asks. */
  to(path: string): void {
    if (this.wanted === null && isAt(path)) return;
    if (this.wanted !== null || HOLDS.some(isHeld)) this.wanted = path;
    else this.go(path);
  }

  /** Goes, because the person agreed. */
  agree(): void {
    const path = this.wanted;
    this.wanted = null;
    if (path !== null) this.go(path);
  }

  /** Stays, and forgets where it would have led. */
  stay(): void {
    this.wanted = null;
  }
}

/** The way out of the screens of this page. */
export const leave = new Leave();
