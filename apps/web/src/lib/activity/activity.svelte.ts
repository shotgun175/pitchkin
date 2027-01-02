// The feed while somebody looks at it: it follows the phone's copy, and gets older changes when asked.
import { liveQuery } from 'dexie';
import type { App } from '../app/app.svelte';
import { readFeed, type FeedPage } from './pages';

/** How many lines come at a time. */
const STEP = 50;

/** Why older changes did not come: only without a network is there something that a person can do. */
export type Trouble = 'offline' | 'other';

/** What the feed needs of the app. */
export type FeedApp = Pick<App, 'store' | 'history'>;

/** The lines that are shown, and the way to more of them. */
export class Activity {
  private readonly app: FeedApp;
  /** The groups of which the server gives nothing any more. */
  private left = $state.raw<readonly string[]>([]);
  private count = $state(STEP);
  private shown = $state.raw<FeedPage | null>(null);
  private busy = $state(false);
  private trouble = $state<Trouble | null>(null);

  /** Creates it; nothing is read before `watch`. */
  constructor(app: FeedApp) {
    this.app = app;
  }

  /** What there is to show; null while nothing is read yet. */
  get page(): FeedPage | null {
    return this.shown;
  }
  /** Says that older changes are on their way. */
  get isBusy(): boolean {
    return this.busy;
  }
  /** Why the last try to get older changes failed; null when it did not. */
  get problem(): Trouble | null {
    return this.trouble;
  }

  /** Follows the phone's copy until the function that it gives is called. Call it from an effect. */
  watch(): () => void {
    const { count, left } = this;
    // Read here and not in the question, so that the effect follows the app to another connection.
    const { store } = this.app;
    const query = async (): Promise<FeedPage> => store.read((all) => readFeed(all, count, left));
    const subscription = liveQuery(query).subscribe({
      next: (page) => (this.shown = page),
      // What was there last stays when the database is gone.
      error: () => undefined,
    });
    return () => subscription.unsubscribe();
  }

  /** Shows more lines, and first gets the changes that they need, one group after another. */
  async more(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.trouble = null;
    const count = (this.shown?.lines.length ?? 0) + STEP;
    try {
      const asked: string[] = [];
      for (;;) {
        const { ask } = await this.app.store.read((store) => readFeed(store, count, this.left));
        const next = ask.find((g) => !asked.includes(g));
        if (next === undefined) break;
        asked.push(next);
        const answer = await this.app.history(next);
        if ('more' in answer || answer.problem === 'loading') continue;
        if (answer.problem !== 'not_found') {
          this.trouble = answer.problem === 'offline' ? 'offline' : 'other';
          break;
        }
        this.left = [...this.left, next];
      }
      this.count = count;
    } catch {
      // The store went away, and with it the screen.
    } finally {
      this.busy = false;
    }
  }
}
