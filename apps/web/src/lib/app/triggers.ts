import type { Clock, Rng } from '@pitchkin/engine';
import { dueAt, waitAfter, type SyncMeta, type Trigger } from '../sync';

/**
 * How a round ended for the triggers: `busy` when another tab was at it, `failed` when the server took nothing,
 * and `silent` when nothing came back at all.
 */
export type Ended = 'done' | 'busy' | 'failed' | 'silent';
/** Who is here: somebody, nobody, or nobody can say before the server is asked. */
export type Who = 'here' | 'nobody' | 'unknown';

/** What the triggers need of the page around them. */
export type TriggerPorts = {
  clock: Clock;
  rng: Rng;
  /** Calls a function after a time, and gives what takes that back. */
  after: (ms: number, fn: () => void) => () => void;
  meta: () => Promise<SyncMeta>;
  /** Makes one round; it rejects when the store took no more. */
  round: () => Promise<Ended>;
  isOnline: () => boolean;
  isVisible: () => boolean;
  /** Says whether something waits on this phone that a round would send. */
  hasUnsent: () => boolean;
  who: () => Who;
};

/** The least time between two rounds that only the clock asks for. */
const TICK = 30_000;
/** How often a page that is seen asks whether somebody has signed in elsewhere on this phone. */
const LOOK = 60_000;
/** The wait after a round that could not even store when the next one may start. */
const REST = 5_000;
/** The wait for another tab that is at it. */
const TURN = 2_000;

/**
 * Starts the rounds of the sync. Whatever asks for one goes through `dueAt`; all of them share one timer,
 * and there is never more than one round at a time in this tab. What the store says about the next round
 * can be missing or old, so this keeps the least waits by itself as well.
 */
export class Triggers {
  private readonly p: TriggerPorts;
  private wanted: Trigger | null = null;
  private running: Promise<void> | null = null;
  private cancel: (() => void) | null = null;
  /** Counts the plans, so that an older one that reads slowly does not win. */
  private plans = 0;
  private isOn = false;
  /** When the last round ended, and until when none may start. */
  private endedAt: number | null = null;
  private restUntil = 0;
  /** How many rounds since the last answer left something unsent, and until when the next one waits by itself. */
  private failures = 0;
  private retryAt = 0;

  /** Creates them; nothing happens before `start`. */
  constructor(p: TriggerPorts) {
    this.p = p;
  }

  /** Lets rounds start from now on, and the next one by the clock. */
  start(): void {
    this.isOn = true;
    // Whatever was asked for before says nothing of what is wanted now.
    this.endedAt = null;
    void this.fire('tick');
  }

  /** Starts no round anymore; one that runs goes on. */
  stop(): void {
    this.isOn = false;
    this.wanted = null;
    this.clear();
  }

  /** Takes note that the page is no longer seen, so no timer runs. */
  hidden(): void {
    this.clear();
  }

  /** Asks for a round. It resolves when the round has ended, or at once when it has to wait. */
  async fire(trigger: Trigger): Promise<void> {
    if (!this.isOn || !this.mayAsk(trigger)) return;
    if (!this.isAnswered(trigger)) {
      // A change goes before the others: only for one the next round comes soon when another tab is at it.
      if ((this.wanted ?? 'tick') === 'tick' || trigger === 'change') this.wanted = trigger;
      // Something new may find a server that answers again.
      this.retryAt = 0;
    }
    // The page may have been hidden since the last round, and then no timer runs.
    this.wanted ??= 'tick';
    await (this.running ?? this.plan());
  }

  /** Says whether a trigger may start a round now, by who is here and whether there is a network. */
  private mayAsk(trigger: Trigger): boolean {
    if (!this.p.isOnline()) return false;
    const who = this.p.who();
    if (who === 'here' || trigger === 'open') return true;
    if (who === 'unknown') return trigger !== 'tick';
    return trigger === 'visible' && this.since() >= LOOK;
  }

  /** Says whether a trigger that only wants a fresh view has one, or gets it from the round that runs. */
  private isAnswered(trigger: Trigger): boolean {
    if (trigger !== 'open' && trigger !== 'visible') return false;
    return this.running !== null || this.since() < TURN;
  }

  /** Says whether the clock was set back since the last round, so that no time from before counts. */
  private wasSetBack(): boolean {
    return this.endedAt !== null && this.endedAt > this.p.clock.now();
  }

  /** How long ago the last round ended; a clock that was set back says nothing. */
  private since(): number {
    const { endedAt } = this;
    return endedAt === null || this.wasSetBack()
      ? Number.POSITIVE_INFINITY
      : this.p.clock.now() - endedAt;
  }

  /** Takes the timer back. */
  private clear(): void {
    this.plans += 1;
    this.cancel?.();
    this.cancel = null;
  }

  /** Starts the round that is wanted, or sets the timer for it. */
  private async plan(): Promise<void> {
    this.clear();
    const { plans } = this;
    const meta = await this.p.meta().catch(() => null);
    const { wanted } = this;
    if (plans !== this.plans || wanted === null) return;
    if (meta === null) {
      // The store may be back in a moment, and nothing else would ask for the round that is wanted.
      if (this.isOn && this.p.isVisible()) this.cancel = this.p.after(REST, () => void this.plan());
      return;
    }
    if (!this.isOn || this.running !== null || !this.mayAsk(wanted)) return;
    const now = this.p.clock.now();
    const least = wanted === 'tick' ? now + TICK - Math.min(this.since(), TICK) : this.rest(now);
    const due = this.wasSetBack() ? now : dueAt(meta, wanted, now);
    const wait = Math.max(due, least) - now;
    if (wait <= 0) await this.run(wanted);
    else if (this.p.isVisible()) this.cancel = this.p.after(wait, () => void this.plan());
  }

  /** The end of a rest, or of the wait after a failure, unless the clock was set back since. */
  private rest(now: number): number {
    return Math.max(
      this.restUntil > now + REST ? now : this.restUntil,
      this.wasSetBack() ? now : this.retryAt,
    );
  }

  /** Makes a round, and plans the next one. */
  private async run(trigger: Trigger): Promise<void> {
    this.wanted = null;
    const round = async (): Promise<void> => {
      let rest = 0;
      try {
        const ended = await this.p.round();
        // What waits may be from before the network was gone, or from before this page.
        const isWanted = trigger === 'change' || this.p.hasUnsent();
        // A round of another tab says nothing of the server.
        if (ended === 'done') this.failures = 0;
        else if (ended !== 'busy' && isWanted) {
          // It was not sent, and the clock alone would ask only after half a minute. A server that says nothing
          // is asked no later than by the clock: the network may be back, and what others changed waits as well.
          const step = waitAfter(this.failures, this.p.rng);
          const wait = ended === 'silent' ? Math.min(step, TICK) : step;
          this.failures += 1;
          this.wanted = 'change';
          this.retryAt = this.p.clock.now() + wait;
        }
        if (ended === 'busy' && (trigger === 'change' || this.p.who() === 'unknown')) {
          // The other tab may have looked at the queue before this change was in it, or be stopped.
          this.wanted = trigger;
          rest = TURN;
        }
      } catch {
        rest = REST;
      }
      this.endedAt = this.p.clock.now();
      this.restUntil = this.endedAt + rest;
    };
    this.running = round();
    await this.running;
    this.running = null;
    this.wanted ??= 'tick';
    void this.plan();
  }
}
