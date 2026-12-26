import type { AppPorts } from './app.svelte';
import { finishLeaving, type ExitPorts } from './exits';

/** How often a sign-out that the server does not know of yet is tried again. */
const AGAIN = 60_000;

/** What a sign-out that waits needs of the app. */
export type PendingPorts = Pick<AppPorts, 'after' | 'isVisible'> & {
  exits: () => ExitPorts;
  isOver: () => boolean;
  /** Shows that nobody is here, and what the sign-out waits for. */
  waits: (why: 'offline' | 'other_tab') => void;
  /** Hears that the phone is clean, and that the service worker went with the rest. */
  cleaned: () => void;
  /** Starts the app anew on a clean phone. */
  restart: () => Promise<void>;
  /** Ends an app that cannot start. */
  broke: () => Promise<void>;
};

/** A sign-out that was begun and waits for the server, or for another tab. Until it is finished nobody comes in. */
export class Pending {
  private readonly p: PendingPorts;
  private isPending = $state(false);
  private resuming: Promise<boolean> | null = null;
  /** Takes the timer back that tries again to finish a sign-out; there is one at most. */
  private dropAgain = (): void => undefined;

  /** Creates it; nothing waits yet. */
  constructor(p: PendingPorts) {
    this.p = p;
  }

  /** Says that there is one. */
  get isOn(): boolean {
    return this.isPending;
  }

  /** Finishes a sign-out that was begun, if there is one; false when that has to wait. */
  async finish(): Promise<boolean> {
    const end = await finishLeaving(this.p.exits());
    if (this.p.isOver()) return false;
    if (end === 'done') this.p.cleaned();
    if (end === 'none' || end === 'done') return true;
    this.isPending = true;
    this.p.waits(end);
    this.dropAgain();
    // Whoever looks again starts it anew.
    if (this.p.isVisible()) this.dropAgain = this.p.after(AGAIN, () => void this.resume());
    return false;
  }

  /** Tries again to finish a sign-out, and starts the app anew when it is finished. */
  resume(): Promise<boolean> {
    this.resuming ??= (async () => {
      if (!this.isPending) return true;
      if (this.p.isOver() || !(await this.finish())) return false;
      await this.p.restart();
      this.isPending = false;
      return true;
    })()
      .catch(async () => {
        await this.p.broke();
        return false;
      })
      .finally(() => (this.resuming = null));
    return this.resuming;
  }

  /** Lets no timer run, as while nobody sees the page. */
  rest(): void {
    this.dropAgain();
  }
}
