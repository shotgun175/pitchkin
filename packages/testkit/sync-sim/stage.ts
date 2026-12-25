import type { Lock } from '../../../apps/web/src/lib/sync/ports';

/** What pauses a piece of work until it is its turn; fast-check's scheduler is one, and so is a stage. */
export type Turns = { schedule<T>(task: Promise<T>, label?: string): Promise<T> };

/** Who goes on: a number for each turn, or whoever is chosen of those who wait, by their labels. */
export type Order = readonly number[] | ((waiting: readonly string[]) => number);

/** Somebody who waits for a turn. */
type Waiting = { label: string; go: () => void };

/**
 * Lets several pieces of work go on at the same time, of which only one ever runs: the others stand still
 * where they wait for a turn, and a list of numbers says who goes on. What happens in between may take
 * the time it likes, so the same numbers always give the same story, whatever the computer does beside it.
 */
export class Stage implements Turns {
  /** Who went on, for a failure to show. */
  readonly trace: string[] = [];
  private readonly waiting: Waiting[] = [];
  private order: Order = [];
  private turn = 0;
  /** How much of the work has not ended, and how much of that does not stand still. */
  private open = 0;
  private running = 0;
  private wake: (() => void) | null = null;
  private failures: unknown[] = [];

  /** Says whether more than one piece of work goes on. */
  get isShared(): boolean {
    return this.open > 1;
  }

  /** Waits for a turn. Without other work beside it the turn comes at once. */
  async schedule<T>(task: Promise<T>, label = ''): Promise<T> {
    if (this.isShared) await this.hold(label).come(true);
    return task;
  }

  /**
   * Stands still until somebody else calls `come`, and then until it is its turn; `gate` ends with that.
   * Whoever holds a lock calls it for the next in line.
   */
  hold(label: string): { gate: Promise<void>; come: (isSelf?: boolean) => Promise<void> } {
    let go = (): void => undefined;
    const gate = new Promise<void>((resolve) => (go = resolve));
    this.running -= 1;
    this.settle();
    const come = (): Promise<void> => {
      this.waiting.push({ label, go });
      this.settle();
      return gate;
    };
    return { gate, come };
  }

  /** Adds work beside what is going on, such as a request that arrives a second time. */
  spawn(label: string, work: () => Promise<unknown>): void {
    this.begin(label, work).catch((error: unknown) => this.failures.push(error));
  }

  /**
   * Plays pieces of work side by side until all of them and whatever they added have ended, and gives
   * their results. Each number of the order picks who goes on among those who wait; after the last one
   * it is always the first.
   */
  async play<T>(
    works: readonly { label: string; work: () => Promise<T> }[],
    order: Order = [],
  ): Promise<T[]> {
    if (this.open > 0) throw new Error('the stage is taken');
    [this.order, this.turn, this.failures] = [order, 0, []];
    this.trace.length = 0;
    // All are counted before the first starts, or it would run on alone.
    const done = works.map(({ label, work }) => this.begin(label, work));
    const results = Promise.allSettled(done);
    await this.drive();
    const settled = await results;
    for (const result of settled) if (result.status === 'rejected') throw result.reason;
    if (this.failures.length > 0) throw this.failures[0];
    return settled.map((result) => (result as PromiseFulfilledResult<T>).value);
  }

  /** Counts a piece of work, lets it wait for its first turn, and then does it. */
  private async begin<T>(label: string, work: () => Promise<T>): Promise<T> {
    this.open += 1;
    this.running += 1;
    try {
      // The others of the same play are counted meanwhile.
      await Promise.resolve();
      await this.schedule(Promise.resolve(), label);
      return await work();
    } finally {
      this.open -= 1;
      this.running -= 1;
      this.settle();
    }
  }

  /** Tells the driver when nothing runs any more. */
  private settle(): void {
    if (this.running > 0) return;
    this.wake?.();
    this.wake = null;
  }

  /** Lets one after the other go on, each until it stands still again or ends. */
  private async drive(): Promise<void> {
    while (this.open > 0) {
      if (this.running > 0) {
        await new Promise<void>((resolve) => (this.wake = resolve));
        continue;
      }
      const { order, turn, waiting } = this;
      const wanted =
        typeof order === 'function' ? order(waiting.map(({ label }) => label)) : (order[turn] ?? 0);
      const pick = wanted % Math.max(1, waiting.length);
      this.turn += 1;
      const [next] = this.waiting.splice(pick, 1);
      if (next === undefined) throw new Error('everybody waits for somebody else');
      this.trace.push(next.label);
      this.running += 1;
      next.go();
    }
  }
}

/**
 * The lock that the tabs of one phone share. Who gets it next still waits for a turn. Tabs with a lock
 * each are not kept safe: an answer that one asked for before the other changed who is here may settle
 * what was typed in doubt since. The app does not sync in a browser without a lock for all its tabs.
 */
export class StageLock implements Lock {
  /** For each name that is held, who waits for it. */
  private readonly lines = new Map<string, (() => void)[]>();

  /** Creates the lock of a phone on a stage. */
  constructor(private readonly stage: Stage) {}

  async run<T>(
    name: string,
    fn: () => Promise<T>,
    o: { ifFree?: boolean } = {},
  ): Promise<T | 'taken'> {
    const line = this.lines.get(name);
    if (line === undefined) this.lines.set(name, []);
    else if (o.ifFree === true) return 'taken';
    else {
      const { gate, come } = this.stage.hold(name);
      line.push(() => void come());
      await gate;
    }
    try {
      return await fn();
    } finally {
      const next = this.lines.get(name)?.shift();
      if (next === undefined) this.lines.delete(name);
      else next();
    }
  }
}
