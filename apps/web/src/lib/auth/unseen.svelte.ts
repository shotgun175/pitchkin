// The word at the start of the app for a person whose recovery codes nobody saw, or who left before they said
// that they saved them. Right after a sign-in the screen for that has it instead.
import type { App } from '../app/app.svelte';
import { webLock } from '../app/lock';
import type { Lock } from '../sync';
import { CODES_LOCK, unseenHeard } from './codes';
import type { Problem } from './errors';

/** What it needs of the app. */
export type UnseenPorts = {
  app: Pick<App, 'phase' | 'identity' | 'settings' | 'signup' | 'time'>;
  lock?: Lock;
};

/** Finds the word once, for whoever is here when the app has started. */
export class Unseen {
  private readonly p: UnseenPorts;
  private hasLooked = false;
  private found = $state.raw<{ account: string; problem: Problem } | null>(null);

  /** Creates it; it looks for nothing yet. */
  constructor(p: UnseenPorts) {
    this.p = p;
  }

  /** The word for whoever is here now, until it is put away. */
  get codes(): Problem | null {
    const { found } = this;
    return found !== null && found.account === this.p.app.identity?.account ? found.problem : null;
  }

  /**
   * Looks, the first time that it is called.
   *
   * @param isNews Says that a round has just found somebody whose codes were lost, so it looks again.
   */
  async look(isNews = false): Promise<void> {
    if (this.hasLooked && !isNews) return;
    this.hasLooked = true;
    const { app } = this.p;
    // One whose invite has run out is of no use to anybody, and it holds a name and an email.
    await app.signup.get(app.time).catch(() => undefined);
    if (this.account() === null) return;
    try {
      const { unseenCodes } = await import('./unseen-part');
      // Another tab may show the codes at this moment. It has the lock until the person is done with them.
      await (this.p.lock ?? webLock).run(CODES_LOCK, async () => {
        const account = this.account();
        if (account === null) return;
        const problem = await unseenCodes(app.settings, account, app.time);
        if (problem !== null) this.found = { account, problem };
      });
    } catch {
      // Also when that file does not load. The note is still there, and the next start finds it.
    }
  }

  /** Puts the word away for good. */
  dismiss(): void {
    const { found } = this;
    this.found = null;
    if (found !== null) void unseenHeard(this.p.app.settings, found.account);
  }

  private account(): string | null {
    const { phase, identity } = this.p.app;
    return phase === 'ready' ? (identity?.account ?? null) : null;
  }
}
