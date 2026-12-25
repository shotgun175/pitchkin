import { isObject, utf8Length, type Clock, type Rng } from '@pitchkin/engine';
import { BATCH_LIMITS } from './outbox';
import type { Reply } from './ports';
import { FAILED, type End, type Round } from './round';
import { afterMidnight, isTooFar, spreadOut, toldWait, waitAfter } from './schedule';
import type { Settled } from './settle';
import type { OutboxItem } from './types';

/** How many requests of a round may look for the group that makes a pull fail. */
const HUNT_REQUESTS = 8;
/** The first time something that failed by itself is left alone, and the longest. */
const [REST, LONGEST_REST] = [60_000, 3_600_000];
/** The wait during maintenance when the server names none, in seconds. */
const MAINTENANCE = 300;

/** Something left alone until a time, and how often in a row that was. */
type Rest = { until: number; times: number };

/** What the handling of failures needs of the world around it. */
type TroublePorts = {
  clock: Clock;
  rng: Rng;
  /** Marks items of the queue as invalid. */
  refuse: (ids: readonly string[]) => Promise<void>;
};

/**
 * What a client remembers of what went wrong, and what it does about it: it sends less, sends nothing for
 * a while, leaves one item or one group alone, or looks for the one that is to blame. All of it is in
 * memory only, so that a restart tries everything again.
 */
export class Trouble {
  private readonly p: TroublePorts;
  /** How many ops a batch may hold: halved when requests with ops fail, doubled when they work. */
  private mostOps = BATCH_LIMITS.ops;
  private failedBatches = 0;
  private failedPulls = 0;
  /** How many rounds in a row the server took no ops. */
  private failedSends = 0;
  /** Items that failed alone, or that no answer changed: the others go on without them. */
  private readonly aside = new Map<string, Rest>();
  /** Groups whose pull failed. */
  private readonly rests = new Map<string, Rest>();
  /** Groups whose next page of a load failed or was refused. */
  private readonly loadRests = new Map<string, Rest>();
  /** The sets of groups among which one makes a pull fail, where the last round stopped looking. */
  private suspects: string[][] = [];
  /** Until when nothing is sent, by group, '' for all of them. */
  private readonly paused = new Map<string, number>();

  /** Creates one that remembers nothing. */
  constructor(p: TroublePorts) {
    this.p = p;
  }

  /** Forgets everything, as when somebody else is here. */
  forget(): void {
    for (const memory of [this.aside, this.rests, this.loadRests, this.paused]) memory.clear();
    this.suspects = [];
    this.failedPulls = 0;
    this.failedBatches = 0;
    this.failedSends = 0;
    this.mostOps = BATCH_LIMITS.ops;
  }

  /** Forgets a group that left. */
  forgetGroup(g: string): void {
    for (const memory of [this.rests, this.loadRests, this.paused]) memory.delete(g);
  }

  /** How many ops the next batch may hold. */
  get opsAtMost(): number {
    return this.mostOps;
  }

  /** Says whether nothing of a group is to be sent for now, or nothing at all when it is ''. */
  isPaused(g: string): boolean {
    const now = this.p.clock.now();
    const until = this.paused.get(g) ?? 0;
    if (isTooFar(until, now)) this.paused.delete(g);
    return now < (this.paused.get(g) ?? 0);
  }

  /** Says whether an item is to be left alone for now. */
  isAside(id: string): boolean {
    return this.isResting(this.aside.get(id));
  }

  /** Says whether the load of a group has to wait. */
  isLoadToWait(g: string): boolean {
    return this.isResting(this.loadRests.get(g));
  }

  /** Says whether the last pull of a group failed, so that it is asked for by itself. */
  isDoubtful(g: string): boolean {
    return this.rests.has(g);
  }

  /** Goes on with the search where the last round stopped; false when there is none. */
  resumeHunt(round: Round): boolean {
    if (this.suspects.length === 0) return false;
    round.asks = this.suspects;
    this.suspects = [];
    round.hunt = 'halves';
    return true;
  }

  /** Counts a request of a search; false when the round has sent enough of them, and the next goes on. */
  mayHunt(round: Round): boolean {
    if (round.hunt === 'none') return true;
    if (round.hunted === HUNT_REQUESTS) {
      this.suspects = round.asks ?? [];
      return false;
    }
    round.hunted += 1;
    return true;
  }

  /** Takes note that the pull of some groups worked. */
  pulled(ask: readonly string[]): void {
    for (const g of ask) this.rests.delete(g);
  }

  /** Takes note that a pull worked that was not part of a search. */
  pullsWork(): void {
    this.failedPulls = 0;
  }

  /** Takes note that a page of a load came. */
  loaded(g: string): void {
    this.loadRests.delete(g);
  }

  /** Leaves a load alone whose page cannot be used. */
  loadBroke(g: string): void {
    this.leaveAlone(this.loadRests, g);
  }

  /** Says whether a group is not to be pulled with others, because it makes a pull fail or may do so. */
  isLeftOut(g: string): boolean {
    return this.isResting(this.rests.get(g)) || this.suspects.some((ids) => ids.includes(g));
  }

  /** Says whether something is still to be left alone. */
  private isResting(rest: Rest | undefined): boolean {
    const now = this.p.clock.now();
    if (rest !== undefined && isTooFar(rest.until, now)) rest.until = now;
    return rest !== undefined && now < rest.until;
  }

  /** Leaves something alone, longer each time in a row, or for as long as the server says. */
  private leaveAlone(rests: Map<string, Rest>, id: string, seconds?: number): void {
    const times = (rests.get(id)?.times ?? 0) + 1;
    const wait = Math.min(REST * 2 ** (times - 1), LONGEST_REST);
    const { clock, rng } = this.p;
    const ms = seconds === undefined ? spreadOut(wait, rng) : toldWait(seconds, rng);
    rests.set(id, { until: clock.now() + ms, times });
  }

  /** What an answer says about how much to send next, and when. */
  afterOps(round: Round, batch: readonly OutboxItem[], settled: Settled): void {
    for (const { g, seconds } of settled.pause) this.pauseSending(g ?? '', this.told(seconds));
    if (round.failed !== null) this.countFailure(round, round.failed, settled);
    round.failed = null;
    if (batch.length === 0) return;
    this.failedBatches = 0;
    this.failedSends = 0;
    this.mostOps = Math.min(this.mostOps * 2, BATCH_LIMITS.ops);
    const { del, put, pause, busy } = settled;
    const isRefused = (id: string): boolean =>
      put.some((item) => item.id === id && item.reason !== null);
    const isAway = (g: string): boolean =>
      busy.has(g) || pause.some((p) => p.g === null || p.g === g);
    for (const { id, g } of batch) {
      if (del.includes(id) || isRefused(id) || isAway(g)) {
        this.aside.delete(id);
        continue;
      }
      round.tries.failed('item', id);
      if (round.tries.isOver('item', id)) this.leaveAlone(this.aside, id);
    }
    if (busy.size === 0) return;
    round.busy += 1;
    for (const g of busy) round.tries.failed('busy', g);
  }

  /** The end of a wait the server named, in seconds. */
  private told(seconds: number): number {
    return this.p.clock.now() + toldWait(seconds, this.p.rng);
  }

  /** Sends nothing of a group until a time, or nothing at all when the group is ''; no wait gets shorter. */
  private pauseSending(g: string, until: number): void {
    const last = this.isPaused(g) ? (this.paused.get(g) ?? 0) : 0;
    this.paused.set(g, Math.max(until, last));
  }

  /**
   * Stops the sending for as long as the server says that it takes no ops; false when it names no time.
   * A quota that is used up is one of the day.
   */
  private pauseForAll(reply: Reply): boolean {
    if (reply.kind !== 'problem') return false;
    const { code, retryAfter } = reply;
    if (retryAfter !== null && retryAfter > 0) this.pauseSending('', this.told(retryAfter));
    else if (code === 'quota_exhausted')
      this.pauseSending('', afterMidnight(this.p.clock.now(), this.p.rng));
    else return false;
    return true;
  }

  /**
   * Counts a batch that failed while the server answers everything else. The second time in a row half
   * as many ops go out, and one that failed twice by itself is left alone for a while. After the second
   * in one round nothing is sent for a while, longer each time, however well the pulls work.
   */
  private countFailure(round: Round, batch: readonly OutboxItem[], { del }: Settled): void {
    const left = batch.filter(({ id }) => !del.includes(id));
    // It landed after all, and only its answer was lost.
    if (left.length === 0) return;
    round.tries.failed('batch');
    if (round.tries.isOver('batch')) {
      const { clock, rng } = this.p;
      this.pauseSending('', clock.now() + waitAfter(this.failedSends, rng));
      this.failedSends += 1;
    }
    this.failedBatches += 1;
    if (this.failedBatches < 2) return;
    const [alone] = batch;
    if (batch.length > 1) {
      this.mostOps = Math.max(1, batch.length >> 1);
      if (this.mostOps === 1) this.failedBatches = 0;
    } else if (alone !== undefined) {
      this.leaveAlone(this.aside, alone.id);
      this.failedBatches = 0;
    }
  }

  /** Decides what a request that brought no answer to read means for the round. */
  async failed(
    round: Round,
    ask: string[],
    batch: OutboxItem[],
    reply: Reply,
  ): Promise<End | null> {
    const retryAfter = (reply.kind === 'problem' ? reply.retryAfter : null) ?? 0;
    if (reply.kind === 'problem') {
      const { status, code, details } = reply;
      if (status === 503 && code === 'maintenance')
        return { status: 'maintenance', wait: 'told', retryAfter: reply.retryAfter ?? MAINTENANCE };
      if (status === 429) return { ...FAILED, retryAfter };
      if (batch.length > 0 && status === 413)
        return this.shrink(round, batch, code === 'too_heavy' ? details : null);
      if (batch.length > 0 && status === 400 && (await this.refuseListed(batch, details)))
        return null;
    }
    if (reply.kind === 'blocked' && (reply.status === 429 || reply.status === 403))
      return { ...FAILED, wait: 'midnight' };

    const end: End =
      reply.kind === 'offline' ? { status: 'offline', wait: 'gap' } : { ...FAILED, retryAfter };
    if (batch.length > 0) {
      // Only what is written has to wait, so the pull goes on without the ops. Where the server says for
      // how long, no op is to blame.
      if (!this.pauseForAll(reply)) round.failed = batch;
      return null;
    }
    if (reply.kind === 'offline') return end;
    // The pull fails without the ops too, so they are not to blame.
    round.failed = null;
    return this.huntDown(round, ask, end);
  }

  /** Decides what it means that a change made at once brought no answer to read. */
  failedAlone(reply: Reply): End {
    this.pauseForAll(reply);
    return FAILED;
  }

  /** Makes the next batches smaller, or marks the one item that is too much by itself. */
  private async shrink(round: Round, batch: OutboxItem[], details: unknown): Promise<null> {
    const [first] = batch;
    if (batch.length === 1 && first !== undefined) {
      await this.p.refuse([first.id]);
      return null;
    }
    const allowed = isObject(details) ? details['allowed'] : null;
    const weight = batch.reduce((sum, item) => sum + item.weight, 0);
    if (typeof allowed === 'number') round.weight = Math.min(allowed, weight - 1);
    else round.bytes = utf8Length(JSON.stringify(batch.map(({ op }) => op))) >> 1;
    return null;
  }

  /** Marks the ops an error names as invalid; false when it names none. */
  private async refuseListed(batch: readonly OutboxItem[], details: unknown): Promise<boolean> {
    const issues = isObject(details) && Array.isArray(details['issues']) ? details['issues'] : [];
    const ids = (issues as unknown[]).flatMap((issue) => {
      const path = isObject(issue) ? issue['path'] : null;
      const at = typeof path === 'string' ? /^ops\.(\d+)/.exec(path)?.[1] : undefined;
      const item = at === undefined ? undefined : batch[Number.parseInt(at, 10)];
      return item === undefined ? [] : [item.id];
    });
    if (ids.length > 0) await this.p.refuse(ids);
    return ids.length > 0;
  }

  /**
   * After a pull failed: the second time in a row it asks for no group at all, and when that works looks
   * for the group that is to blame by halves, so that the others go on.
   */
  private huntDown(round: Round, ask: string[], end: End): End | null {
    const [alone] = ask;
    // The pull of no group fails too, so no group is to blame.
    if (alone === undefined) return end;
    const asks = (round.asks ??= []);
    if (round.hunt === 'none' && !this.rests.has(alone)) {
      this.failedPulls += 1;
      if (this.failedPulls < 2) return end;
      round.hunt = 'control';
      return null;
    }
    asks.shift();
    if (ask.length === 1) this.leaveAlone(this.rests, alone);
    else {
      const half = ask.length >> 1;
      asks.unshift(ask.slice(0, half), ask.slice(half));
    }
    if (asks.length === 0) round.hunt = 'none';
    return null;
  }

  /** Decides what a page that did not come means: mostly that this group waits and the others go on. */
  failedLoad(round: Round, g: string, reply: Reply): End | null {
    if (reply.kind === 'offline') return { status: 'offline', wait: 'gap' };
    if (reply.kind === 'blocked' && (reply.status === 429 || reply.status === 403))
      return { ...FAILED, wait: 'midnight' };
    if (reply.kind === 'problem') {
      const { status, code } = reply;
      const retryAfter = reply.retryAfter ?? undefined;
      if (status === 503 && code === 'maintenance')
        return { status: 'maintenance', wait: 'told', retryAfter: retryAfter ?? MAINTENANCE };
      if (code === 'rate_limited' || (status >= 500 && retryAfter !== undefined))
        return { ...FAILED, retryAfter: retryAfter ?? 0 };
      if (status === 429) {
        this.leaveAlone(this.loadRests, g, retryAfter);
        return null;
      }
      if (status === 404 && !round.inDoubt.has(g)) {
        round.inDoubt.add(g);
        (round.asks ??= []).push([g]);
        return null;
      }
    }
    this.leaveAlone(this.loadRests, g);
    round.tries.failed('page');
    return round.tries.isOver('page') ? FAILED : null;
  }
}
