import {
  isObject,
  SYNC_LIMITS,
  type Clock,
  type GoneReason,
  type GroupFold,
  type MembershipRow,
  type OpRecord,
  type OpResult,
  type PhoneOp,
  type Rng,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { addTo, agrees, canRead, foldOf, pull, typedEntity, typedSeats } from './apply';
import { loadPage, pagePath, rowsOn } from './bootstrap';
import { historyPath, lowestCached, olderPage } from './history';
import { BATCH_LIMITS, nextBatch, utf8Bytes } from './outbox';
import { OUTBOX_LOCK, SYNC_LOCK, type Lock, type Reply, type Transport } from './ports';
import { isOlder, readHistory, readPage, readSync, rowsIn } from './reply';
import { afterMidnight, busyWait, GAP, spreadOut, toldWait, waitAfter } from './schedule';
import { settle, unowned, type Answer, type Settled } from './settle';
import { Tries } from './tries';
import type { Commit, Identity, LocalGroup, LocalStore, OutboxItem, SyncMeta } from './types';

/** What the client needs of the world around it. */
export type SyncPorts = {
  store: LocalStore;
  lock: Lock;
  transport: Transport;
  clock: Clock;
  rng: Rng;
  /** The app's own version. */
  version: string;
  /** Takes the violations of the page's security policy since it was last asked. */
  diag?: () => { csp: number; dirs: Record<string, number> } | null;
  /**
   * How many sign-ins and joins have finished on this phone, in any tab. The app raises it once the
   * answer to one is in and before it syncs. An answer to a question asked before the last of them is
   * thrown away: a late 401 must not end the session that has just begun.
   */
  signIns?: () => number;
  /** Waits. Without it a change the server was too busy for is sent again at once. */
  pause?: (ms: number) => Promise<void>;
};

/** How a round ended and what the app has to say about it. */
export type SyncOutcome = {
  /** 'done' only when nothing is left that a round could do; 'waiting' when something is, now or later. */
  status:
    | 'done'
    | 'offline'
    | 'waiting'
    | 'busy'
    | 'refresh'
    | 'maintenance'
    | 'signed_out'
    | 'device_revoked';
  /** How many queued changes were given up because somebody else had made them. */
  discarded: number;
  /** How many ops the pulls brought. */
  newOps: number;
  /** Every group the server said has left, once each. */
  gone: { g: string; why: GoneReason }[];
};

/** The answer to a change that was sent at once. */
export type SendAnswer = { result: OpResult } | { offline: true } | { problem: string };

/** The most requests of one round. */
const MOST_REQUESTS = 50;
/** How many requests of a round may look for the group that makes a pull fail. */
const HUNT_REQUESTS = 8;
/** The first time something that failed by itself is left alone, and the longest. */
const [REST, LONGEST_REST] = [60_000, 3_600_000];
/** How long an app that is too old waits before it asks again. */
const REFRESH = 3_600_000;
/** The most violations a sync may report, in all and by directive. */
const MOST_VIOLATIONS = 1_000;
/** The wait during maintenance when the server names none, in seconds. */
const MAINTENANCE = 300;

/** The end of a round, with what it says about the next. */
type End = {
  status: SyncOutcome['status'];
  wait: 'gap' | 'backoff' | 'midnight' | 'told' | 'none';
  /** The least wait the server asks for, in seconds. */
  retryAfter?: number;
};

const DONE: End = { status: 'done', wait: 'gap' };
const FAILED: End = { status: 'waiting', wait: 'backoff' };
/** Something is left to do, but nothing failed, so others' changes go on coming as always. */
const LEFT: End = { status: 'waiting', wait: 'gap' };

/** What one round knows. */
type Round = {
  outcome: Omit<SyncOutcome, 'status'>;
  requests: number;
  /** The number of sign-ins when the round last looked; what it knows is of the person here then. */
  signIns: number;
  /** Says that an answer of this round named the person who is here. */
  isConfirmed: boolean;
  /** The sets of groups still to be pulled, each a request; null when that is to be worked out. */
  asks: string[][] | null;
  /** Set for a change sent at once: its group is the only one the round is about. */
  only: string | null;
  /** Groups to ask for although their copy is to be loaded, to learn whether they left. */
  inDoubt: Set<string>;
  /** The groups that were loaded, to be pulled once more for what happened while the pages came. */
  loaded: string[];
  /** Says that the account has more events. */
  hasMoreEvents: boolean;
  weight: number;
  bytes: number;
  /** The batch that failed, until a request without ops tells whether the server works at all. */
  failed: OutboxItem[] | null;
  /** Looks for the group that makes a pull fail: first a pull of none, then halves. */
  hunt: 'none' | 'control' | 'halves';
  /** How many requests looked for it. */
  hunted: number;
  /** How many answers said that the server was too busy. */
  busy: number;
  /** What got nowhere in this round, and how often. */
  tries: Tries;
};

/** What was sent, to read the answer by. */
type Sent = {
  round: Round;
  meta: SyncMeta;
  stored: ReadonlyMap<string, LocalGroup>;
  ask: string[];
  body: SyncRequest;
  batch: OutboxItem[];
};

/** Something left alone until a time, and how often in a row that was. */
type Rest = { until: number; times: number };

/** Says whether the person who is here now may finish what the one before began. */
const isSamePerson = (before: Identity, now: Identity | null): boolean =>
  now !== null &&
  now.tag === before.tag &&
  (before.account === null || before.account === now.account);

/** A report of nothing. */
const NOTHING: NonNullable<SyncRequest['diag']> = Object.freeze({ csp: 0, dirs: {}, sums: 0 });

/** Cuts a count to what the server takes. */
const capped = (n: number): number => Math.min(Math.max(Math.trunc(n), 0), MOST_VIOLATIONS);

/** Says whether the server's next ops follow the rows of a group, whether or not it is to be loaded. */
const isGoodCopy = ({ group, epoch, cursor, member }: LocalGroup): boolean =>
  group !== null && epoch === member.epoch && cursor <= member.head_seq;

/** Says whether a group's own create still waits in the queue. */
const isQueuedCreate =
  (g: string) =>
  ({ op, reason }: OutboxItem): boolean =>
    op.k === 'group.create' && op.g === g && reason === null;

/**
 * Keeps the phone's copy and the server's ledger the same: it sends what waits in the queue, folds in
 * what others did, and loads a group again when its copy cannot be trusted. Every answer becomes one
 * commit, so the app may be stopped at any point.
 */
export class SyncClient {
  private readonly p: SyncPorts;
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
  /** The head of each group whose balances were compared, so each is compared once. */
  private readonly compared = new Map<string, string>();
  /** Whose groups and items the memory above is of. */
  private rememberedFor: Identity | null = null;
  /** What went wrong on the phone and no answer has acknowledged yet. */
  private diag: NonNullable<SyncRequest['diag']> = NOTHING;

  /** Creates a client that remembers nothing; what matters is in the store. */
  constructor(p: SyncPorts) {
    this.p = p;
  }

  /**
   * One full round: sends what waits, pulls every page, and loads what has to be loaded. It rejects with
   * what the store threw, when the store takes no more; the wait for the next round is stored if it can be.
   */
  async sync(): Promise<SyncOutcome> {
    const work = async (): Promise<SyncOutcome> => {
      const round = this.newRound(null);
      try {
        if (await this.isTooOld()) return { status: 'refresh', ...round.outcome };
        await this.recall();
        const end = await this.run(round);
        await this.close(end);
        return { status: end.status, ...round.outcome };
      } catch (error) {
        // The store may refuse this as well. What it said first is what the app has to hear.
        await this.close(FAILED).catch(() => undefined);
        throw error;
      }
    };
    const outcome = await this.p.lock.run(SYNC_LOCK, work, { ifFree: true });
    return outcome === 'taken' ? { status: 'busy', discarded: 0, newOps: 0, gone: [] } : outcome;
  }

  /**
   * Sends one change that cannot wait in the queue, and pulls its group, so that the copy has what the
   * answer speaks of. The change goes out only for the person who was here when it was made.
   */
  async sendNow(op: PhoneOp): Promise<SendAnswer> {
    const before = (await this.p.store.meta()).identity;
    const signIns = this.signIns();
    const answer = await this.p.lock.run(SYNC_LOCK, () => this.sendAlone(op, before, signIns));
    return answer === 'taken' ? { problem: 'busy' } : answer;
  }

  /** Brings the next older page of a group's ops; `more` says whether there are older ones still. */
  async history(g: string): Promise<{ more: boolean } | { problem: string }> {
    const answer = await this.p.lock.run(SYNC_LOCK, () => this.older(g));
    return answer === 'taken' ? { problem: 'busy' } : answer;
  }

  /**
   * Says whether this version heard that it is too old. It asks again once an hour, because what it could
   * not read may be gone, and then what waits here can still be sent.
   */
  private async isTooOld(): Promise<boolean> {
    const { refresh } = await this.p.store.meta();
    const now = this.p.clock.now();
    return refresh?.version === this.p.version && now < refresh.at + REFRESH && now >= refresh.at;
  }

  /** Ends the round of an app that is too old, and remembers that it is. */
  private async tooOld(meta: Partial<SyncMeta> = {}): Promise<End> {
    const refresh = { version: this.p.version, at: this.p.clock.now() };
    await this.p.store.commit({ meta: { ...meta, refresh } });
    return { status: 'refresh', wait: 'gap' };
  }

  /** The number of sign-ins so far. */
  private signIns(): number {
    return this.p.signIns?.() ?? 0;
  }

  /** The state of a round at its start. */
  private newRound(only: string | null): Round {
    return {
      outcome: { discarded: 0, newOps: 0, gone: [] },
      requests: 0,
      signIns: this.signIns(),
      isConfirmed: false,
      asks: null,
      only,
      inDoubt: new Set(),
      loaded: [],
      hasMoreEvents: false,
      weight: BATCH_LIMITS.weight,
      bytes: BATCH_LIMITS.bytes,
      failed: null,
      hunt: 'none',
      hunted: 0,
      busy: 0,
      tries: new Tries(),
    };
  }

  /** Asks and stores until nothing is left to do, or the round has to end. */
  private async run(round: Round): Promise<End> {
    while (round.requests < MOST_REQUESTS) {
      const end = await this.step(round);
      if (end !== null) return end;
    }
    return LEFT;
  }

  /** The next request of a round: ops and a pull in one, else a page of a load. */
  private async step(round: Round): Promise<End | null> {
    if (round.isConfirmed) await this.discard(round);
    const batch = await this.nextOps(round);
    round.asks ??= await this.asksOf(round);
    const ask = await this.nextAsk(round, batch);
    if (ask !== null) return (await this.exchange(round, ask, batch, null)).end;
    if (round.hunt !== 'none') {
      round.hunt = 'none';
      return null;
    }
    if (this.suspects.length > 0) {
      round.asks = this.suspects;
      this.suspects = [];
      round.hunt = 'halves';
      return null;
    }
    const toLoad = (await this.p.store.groups()).filter(
      ({ id, loading }) => loading !== null && !this.isResting(this.loadRests.get(id)),
    );
    const load = toLoad.find(({ id }) => !round.tries.isOver('load', id));
    if (load !== undefined) return this.load(round, load);
    // What was loaded twice and is to be loaded again never comes out right.
    if (toLoad.length > 0) return FAILED;
    if (round.loaded.length === 0) return (await this.isWorkLeft()) ? LEFT : DONE;
    round.asks = [round.loaded];
    round.loaded = [];
    return null;
  }

  /** Says whether something waits that this round could not do: a load, a pull, or an item to be sent. */
  private async isWorkLeft(): Promise<boolean> {
    const { store } = this.p;
    const { identity } = await store.meta();
    const groups = await store.groups();
    if (groups.some(({ id, loading }) => loading !== null || this.isLeftOut(id))) return true;
    if (identity === null) return false;
    const { send } = nextBatch(await store.outbox(), identity, await this.ownSeats(), BATCH_LIMITS);
    return send.length > 0;
  }

  /** The groups the next request asks for, null when no request is needed. */
  private async nextAsk(round: Round, batch: readonly OutboxItem[]): Promise<string[] | null> {
    const asks = round.asks ?? [];
    if (round.hunt === 'control') return [];
    const askable = await this.askable(round);
    while (asks.length > 0) {
      const ask = (asks[0] as string[]).filter((g) => askable.has(g));
      if (ask.length > 0 || !round.isConfirmed) return ask;
      asks.shift();
    }
    // Its own groups come with a batch, so that what lands is on the phone at once.
    const own = new Set([...batch, ...(round.failed ?? [])].map(({ g }) => g));
    if (own.size > 0) return [...own].filter((g) => askable.has(g) && !this.isLeftOut(g));
    return !round.isConfirmed || round.hasMoreEvents ? [] : null;
  }

  /**
   * The groups whose cursor may be sent. A group that is to be loaded has rows that will be replaced, so
   * it is pulled only while that has to wait. One whose create is still queued is new to the server.
   */
  private async askable(round: Round): Promise<Set<string>> {
    const [groups, items] = await Promise.all([this.p.store.groups(), this.p.store.outbox()]);
    const usable = groups.filter(
      (group) =>
        round.inDoubt.has(group.id) ||
        ((group.loading !== '' || this.isToGoOn(group)) && !items.some(isQueuedCreate(group.id))),
    );
    return new Set(usable.map(({ id }) => id));
  }

  /** Says whether the copy of a group is still good to go on from while its load has to wait. */
  private isToGoOn(group: LocalGroup): boolean {
    return isGoodCopy(group) && this.isResting(this.loadRests.get(group.id));
  }

  /** All groups in requests of 500 at most, the ones that failed lately each by itself at the end. */
  private async asksOf({ only }: Round): Promise<string[][]> {
    if (only !== null) return [[only]];
    const ids = (await this.p.store.groups()).map(({ id }) => id);
    const well = ids.filter((id) => !this.rests.has(id) && !this.isLeftOut(id));
    const asks: string[][] = [];
    for (let at = 0; at < well.length; at += SYNC_LIMITS.groupsPerRequest)
      asks.push(well.slice(at, at + SYNC_LIMITS.groupsPerRequest));
    const back = ids.filter((id) => this.rests.has(id) && !this.isLeftOut(id));
    return [...asks, ...back.map((id) => [id])];
  }

  /** Says whether a group is not to be pulled with others, because it makes a pull fail or may do so. */
  private isLeftOut(g: string): boolean {
    return this.isResting(this.rests.get(g)) || this.suspects.some((ids) => ids.includes(g));
  }

  /** Says whether something is still to be left alone. */
  private isResting(rest: Rest | undefined): boolean {
    return rest !== undefined && this.p.clock.now() < rest.until;
  }

  /** Leaves something alone, longer each time in a row, or for as long as the server says. */
  private leaveAlone(rests: Map<string, Rest>, id: string, seconds?: number): void {
    const times = (rests.get(id)?.times ?? 0) + 1;
    const wait = Math.min(REST * 2 ** (times - 1), LONGEST_REST);
    const { clock, rng } = this.p;
    const ms = seconds === undefined ? spreadOut(wait, rng) : toldWait(seconds, rng);
    rests.set(id, { until: clock.now() + ms, times });
  }

  /** The ops the next request takes. */
  private async nextOps(round: Round): Promise<OutboxItem[]> {
    const { identity } = await this.p.store.meta();
    if (identity === null || round.failed !== null || round.hunt !== 'none') return [];
    const now = this.p.clock.now();
    const isPaused = (g: string): boolean => now < (this.paused.get(g) ?? 0);
    if (isPaused('')) return [];
    const items = (await this.p.store.outbox())
      .filter(({ g }) => !isPaused(g) && !round.tries.isOver('busy', g))
      .map((item): OutboxItem => {
        // A guest who signs in keeps the tag, so only the server can say that this is still the guest.
        const isAGuests = item.by.account === null && !round.isConfirmed;
        const mustWait = isAGuests || this.isResting(this.aside.get(item.id));
        // As if it were refused, so that what needs it waits too.
        return mustWait ? { ...item, reason: 'invalid' } : item;
      });
    const seats = await this.ownSeats();
    const limits = {
      ...BATCH_LIMITS,
      ops: this.mostOps,
      weight: round.weight,
      bytes: round.bytes,
    };
    const { send } = nextBatch(items, identity, seats, limits);
    if (round.busy < 2) return send;
    // Whatever keeps the server busy, one group at a time gets past it.
    const first = send[0]?.g;
    return nextBatch(
      items.filter(({ g }) => g === first),
      identity,
      seats,
      limits,
    ).send;
  }

  /** The name the phone has in each of its groups. */
  private async ownSeats(): Promise<Map<string, string>> {
    return new Map((await this.p.store.groups()).map(({ id, member }) => [id, member.seat]));
  }

  /** Gives up what somebody else left in the queue, once the server said who is here. */
  private async discard(round: Round): Promise<void> {
    const { identity } = await this.p.store.meta();
    if (identity === null) return;
    const seats = await this.ownSeats();
    await this.withQueue(async (items) => {
      const { discard } = nextBatch(items, identity, seats, BATCH_LIMITS);
      if (discard.length === 0) return null;
      round.outcome.discarded += discard.length;
      const discarded = (await this.p.store.meta()).discarded + discard.length;
      return { outboxDel: discard.map(({ id }) => id), meta: { discarded } };
    });
  }

  /**
   * Commits a change that depends on the queue, or changes it. Everybody who changes the queue reads it
   * under this lock, so nothing typed meanwhile is written over.
   */
  private async withQueue(
    make: (items: OutboxItem[]) => Commit | null | Promise<Commit | null>,
  ): Promise<void> {
    await this.p.lock.run(OUTBOX_LOCK, async () => {
      const commit = await make(await this.p.store.outbox());
      if (commit !== null) await this.p.store.commit(commit);
    });
  }

  /**
   * Sends a request, unless somebody signed in since the round chose what is in it; null then, and when
   * somebody signed in while it was under way, so that the answer is void.
   */
  private async ask(
    round: Round,
    r: { method: string; path: string; body?: unknown },
  ): Promise<Reply | null> {
    round.requests += 1;
    if (round.signIns === this.signIns()) {
      const reply = await this.p.transport.send(r);
      if (round.signIns === this.signIns()) return reply;
    }
    this.startOver(round);
    return null;
  }

  /** Forgets what the round knows of who is here and what is to be asked. */
  private startOver(round: Round): void {
    round.signIns = this.signIns();
    round.isConfirmed = false;
    round.asks = null;
    round.failed = null;
    round.hunt = 'none';
    round.inDoubt.clear();
    round.loaded = [];
    round.hasMoreEvents = false;
  }

  /** What there is to report, cut to what the server takes; one number too many is refused whole. */
  private report(): SyncRequest['diag'] {
    if (this.diag.csp === 0) this.diag = { ...this.diag, ...this.p.diag?.() };
    const { csp, dirs, sums } = this.diag;
    if (csp === 0 && sums === 0) return null;
    const cut = Object.entries(dirs).map(([name, n]) => [name, capped(n)] as const);
    return { csp: capped(csp), dirs: Object.fromEntries(cut), sums: capped(sums) };
  }

  /**
   * Counts the items a request is about to take as sent, and gives those that are still in the queue.
   * Whoever takes one out of it can so tell whether it may be on its way.
   */
  private async marked(batch: readonly OutboxItem[]): Promise<OutboxItem[]> {
    if (batch.length === 0) return [];
    let sent: OutboxItem[] = [];
    await this.withQueue((items) => {
      const ids = new Set(batch.map(({ id }) => id));
      sent = items.filter(({ id }) => ids.has(id)).map((i) => ({ ...i, tries: i.tries + 1 }));
      return { outboxPut: sent };
    });
    return sent;
  }

  /** One sync request: a batch of the queue or one change made at once, and the cursors of some groups. */
  private async exchange(
    round: Round,
    ask: string[],
    chosen: OutboxItem[],
    op: PhoneOp | null,
  ): Promise<{ end: End | null; result: OpResult | null; reply: Reply | null }> {
    if (round.hunt !== 'none') {
      if (round.hunted === HUNT_REQUESTS) {
        this.suspects = round.asks ?? [];
        return { end: FAILED, result: null, reply: null };
      }
      round.hunted += 1;
    }
    const { store } = this.p;
    const meta = await store.meta();
    const stored = new Map((await store.groups()).map((group) => [group.id, group]));
    const { identity, set } = meta;
    const batch = await this.marked(chosen);
    const cursors = ask.flatMap((g) => {
      const group = stored.get(g);
      return group === undefined ? [] : [[g, group.cursor] as const];
    });
    const body: SyncRequest = {
      tag: identity?.tag ?? null,
      account: identity?.account ?? null,
      cursors: Object.fromEntries(cursors),
      account_seq: identity === null ? null : meta.accountSeq,
      account_rev: set === null ? null : meta.accountRev,
      client_version: this.p.version,
      ops: op === null ? batch.map((item) => item.op) : [op],
      diag: this.report(),
    };
    const reply = await this.ask(round, { method: 'POST', path: '/api/sync', body });
    if (reply === null) return { end: null, result: null, reply };
    const answer = reply.kind === 'ok' ? readSync(reply.body, this.p.version) : null;
    if (answer === null) {
      const end =
        (await this.exit(reply)) ??
        (op === null ? await this.failed(round, ask, batch, reply) : this.failedAlone(reply));
      return { end, result: null, reply };
    }
    this.diag = NOTHING;
    round.tries.failed('answer');
    const taken = await this.take({ round, meta, stored, ask, body, batch }, answer);
    const end = taken === null && round.tries.isOver('answer') ? FAILED : taken;
    const isMine = identity !== null && isSamePerson(identity, answer.me);
    const result = answer.results.find(({ id }) => id === op?.id);
    return { end, result: isMine ? (result ?? null) : null, reply };
  }

  /** Ends the session on the phone when the server says that it is over. No other code does. */
  private async exit(reply: Reply): Promise<End | null> {
    if (reply.kind !== 'problem' || reply.status !== 401) return null;
    if (reply.code === 'device_revoked') {
      await this.wipe('all');
      return { status: 'device_revoked', wait: 'none' };
    }
    if (reply.code !== 'signed_out') return null;
    await this.wipe('keepOutbox');
    return { status: 'signed_out', wait: 'none' };
  }

  /** Empties the store, but for the queue if it is to stay, and for the count of what was given up. */
  private async wipe(wipe: 'all' | 'keepOutbox'): Promise<void> {
    await this.withQueue(async (items) => {
      const { discarded } = await this.p.store.meta();
      const outboxPut = wipe === 'all' ? [] : unowned(items);
      return { wipe, outboxPut, meta: { discarded } };
    });
    this.forget();
  }

  /** Forgets what is of somebody who is no longer here, also when another tab found that out. */
  private async recall(): Promise<void> {
    const { identity } = await this.p.store.meta();
    const last = this.rememberedFor;
    if (identity?.tag !== last?.tag || identity?.account !== last?.account) this.forget();
    this.rememberedFor = identity;
  }

  /** Forgets what was remembered of the last person's groups and items. */
  private forget(): void {
    for (const memory of [this.aside, this.rests, this.loadRests, this.paused, this.compared])
      memory.clear();
    this.rememberedFor = null;
    this.suspects = [];
    this.failedPulls = 0;
    this.failedBatches = 0;
    this.failedSends = 0;
    this.mostOps = BATCH_LIMITS.ops;
  }

  /** Reads an answer: first whose it is, then whether this app can read it, then what it says. */
  private async take(sent: Sent, reply: SyncReply): Promise<End | null> {
    const { round, meta, batch } = sent;
    const { identity } = meta;
    const { me, config } = reply;
    if (identity !== null && !isSamePerson(identity, me)) {
      await this.wipe('keepOutbox');
      round.outcome = { discarded: 0, newOps: 0, gone: [] };
      this.startOver(round);
      return null;
    }
    if (isOlder(this.p.version, config.min_version) || !canRead(rowsIn(reply)))
      return this.tooOld({ config });

    const folded = await this.fold(sent, reply).catch(() => null);
    if (folded === null) return FAILED;
    const { commit, groups, compared, back, newOps, off } = folded;
    const gone = new Map(
      reply.gone.filter(({ g }) => !groups.has(g)).map(({ g, why }) => [g, why] as const),
    );
    addTo(commit, { dropGroups: [...gone.keys()].map((g) => ({ g, keepOutbox: true })) });
    const { account } = reply;
    if (account !== null) addTo(commit, { events: account.events });
    commit.meta = {
      identity: { tag: me.tag, account: me.account },
      config,
      refresh: null,
      ...(account === null ? {} : { accountSeq: account.seq }),
      ...(account === null || account.set === null
        ? {}
        : { set: account.set, accountRev: account.rev }),
    };
    const answer: Answer = {
      sent: new Set(batch.map(({ id }) => id)),
      results: reply.results,
      rows: reply.ops,
      gone,
      back,
      seats: new Map(reply.groups.map(({ g, seat }) => [g, seat])),
      me: { tag: me.tag, account: me.account },
    };
    const settled = await this.store(commit, answer, groups);
    this.rememberedFor = answer.me;

    for (const [g, key] of compared) this.compared.set(g, key);
    if (off > 0) this.diag = { ...this.diag, sums: this.diag.sums + off };
    round.outcome.newOps += newOps;
    for (const [g, why] of gone) {
      for (const memory of [this.rests, this.loadRests, this.paused, this.compared])
        memory.delete(g);
      if (!round.outcome.gone.some((group) => group.g === g)) round.outcome.gone.push({ g, why });
    }
    const isOver = this.plan(sent, reply, groups, gone);
    const isLater = account !== null && account.seq > meta.accountSeq && account.events.length > 0;
    const isMarked = settled.del.length > 0 || settled.put.some(({ reason }) => reason !== null);
    // What the server is too busy for, and what a failed batch leaves to find out, end by themselves.
    const ids = new Set(sent.body.ops.map(({ id }) => id));
    const isBusy = reply.results.some((r) => ids.has(r.id) && 'code' in r && r.code === 'busy');
    const isCounted = isBusy || round.failed !== null;
    if (isOver || isLater || isMarked || isCounted || newOps > 0) round.tries.worked('answer');
    await this.afterOps(round, batch, settled);
    return null;
  }

  /** Folds the ops of an answer into the groups it lists. */
  private async fold(
    { stored, body }: Sent,
    reply: SyncReply,
  ): Promise<{
    commit: Commit;
    groups: Map<string, LocalGroup>;
    compared: Map<string, string>;
    back: Set<string>;
    newOps: number;
    /** How many groups were found not to add up, although they were just loaded. */
    off: number;
  }> {
    const commit: Commit = {};
    const groups = new Map<string, LocalGroup>();
    const compared = new Map<string, string>();
    const back = new Set<string>();
    let newOps = 0;
    let off = 0;
    for (const { boot, ...member } of reply.groups) {
      const had = stored.get(member.g);
      const isAsked = had === undefined || Object.hasOwn(body.cursors, member.g);
      let group = had === undefined ? newGroup(member, boot === 1) : { ...had, member };
      if (had === undefined) back.add(member.g);
      // The flag alone says nothing of a group whose cursor was not sent.
      const { cursor, epoch } = group;
      if (member.epoch !== epoch || cursor > member.head_seq || (isAsked && boot === 1))
        group.loading = '';

      let fold: GroupFold | null = null;
      if (isAsked && (group.loading !== '' || isGoodCopy(group))) {
        const rows = rowsOf(reply.ops, member.g);
        const pulled = rows.length === 0 ? null : await pull(this.p.store, group, rows);
        if (pulled !== null) {
          ({ group, fold } = pulled);
          addTo(commit, pulled.part);
          newOps += rows.length;
        } else if (rows.length > 0 || (!reply.more && cursor < member.head_seq)) {
          group.loading = '';
        }
      }

      const head = `${member.epoch}/${member.head_seq}`;
      const isAtHead = group.loading === null && group.cursor === member.head_seq;
      if (isAtHead && (group.sums === 'loaded' || this.compared.get(member.g) !== head)) {
        fold ??= await foldOf(this.p.store, group);
        if (agrees(fold, member.balances)) group.sums = 'ok';
        else if (group.sums === 'ok') group.loading = '';
        else if (group.sums === 'loaded') {
          group.sums = 'off';
          off += 1;
        }
        compared.set(member.g, head);
      }
      groups.set(member.g, group);
      if (JSON.stringify(group) !== JSON.stringify(had)) addTo(commit, { groups: [group] });
    }
    return { commit, groups, compared, back, newOps, off };
  }

  /** Commits what an answer brought together with what it does to the queue. */
  private async store(
    commit: Commit,
    answer: Answer,
    groups: ReadonlyMap<string, LocalGroup>,
  ): Promise<Settled> {
    let settled = settle([], answer);
    await this.withQueue(async (items) => {
      settled = settle(items, answer);
      await this.addLanded(commit, settled.landed, groups);
      addTo(commit, { outboxPut: settled.put, outboxDel: settled.del });
      return commit;
    });
    return settled;
  }

  /**
   * Gives a row to what the server took and has not sent back yet, as when a page was full: without one
   * it would be in neither the queue nor the copy. Its seq is one too low, so its op replaces it.
   */
  private async addLanded(
    commit: Commit,
    landed: Settled['landed'],
    groups: ReadonlyMap<string, LocalGroup>,
  ): Promise<void> {
    const { store } = this.p;
    for (const { item, seq, rev, isReplay } of landed) {
      const group = groups.get(item.g);
      if (group === undefined || (seq <= group.cursor && group.loading !== '')) continue;
      // It landed some time ago, and what was erased from it since is known once the load is over.
      if (isReplay && group.loading !== null) continue;
      const entity = typedEntity(item.op, rev, seq - 1);
      const isThere =
        entity !== null &&
        (commit.entities?.some(({ id }) => id === entity.id) === true ||
          (await store.entity(item.g, entity.id)) !== null);
      if (entity !== null && !isThere) addTo(commit, { entities: [entity] });

      const names = typedSeats(item.op, rev, seq - 1);
      if (names.length === 0) continue;
      const changed = commit.seats?.findLast(({ g }) => g === item.g)?.rows;
      const rows = changed ?? (await store.seats(item.g));
      const more = names.filter((name) => !rows.some(({ id }) => id === name.id));
      if (more.length > 0) addTo(commit, { seats: [{ g: item.g, rows: [...rows, ...more] }] });
    }
  }

  /** Works out what is still to be asked after an answer; true when that got shorter. */
  private plan(
    { round, stored, ask }: Sent,
    reply: SyncReply,
    groups: ReadonlyMap<string, LocalGroup>,
    gone: ReadonlyMap<string, GoneReason>,
  ): boolean {
    round.isConfirmed = true;
    round.hasMoreEvents = reply.account?.more === true && reply.account.events.length > 0;
    for (const g of ask) this.rests.delete(g);
    let isOver = false;
    if (round.hunt === 'control') round.hunt = 'halves';
    else {
      const asks = (round.asks ??= []);
      const isListed = asks[0] !== undefined && ask.every((g) => asks[0]?.includes(g));
      const hasMore = reply.more && reply.ops.length > 0;
      isOver = isListed && !hasMore;
      if (isOver) asks.shift();
      if (!isListed && hasMore) asks.unshift(ask);
      if (asks.length === 0 && round.hunt === 'halves') round.hunt = 'none';
      if (round.hunt === 'none') this.failedPulls = 0;
    }
    // A group made just now, whose ops the page had no room for.
    const cut = [...groups.values()].filter(
      ({ id, loading, cursor, member }) =>
        !stored.has(id) && loading === null && cursor < member.head_seq,
    );
    if (cut.length > 0) round.asks?.push(cut.map(({ id }) => id));
    if (round.only !== null) return isOver;
    // A group the phone holds and the server did not list, without saying why, because it was not asked.
    for (const g of stored.keys()) {
      if (groups.has(g) || gone.has(g) || ask.includes(g) || round.inDoubt.has(g)) continue;
      round.inDoubt.add(g);
      round.asks?.push([g]);
    }
    return isOver;
  }

  /** What an answer says about how much to send next, and when. */
  private async afterOps(round: Round, batch: OutboxItem[], settled: Settled): Promise<void> {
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
    await this.p.pause?.(busyWait(this.p.rng));
  }

  /** The end of a wait the server named, in seconds. */
  private told(seconds: number): number {
    return this.p.clock.now() + toldWait(seconds, this.p.rng);
  }

  /** Sends nothing of a group until a time, or nothing at all when the group is ''; no wait gets shorter. */
  private pauseSending(g: string, until: number): void {
    this.paused.set(g, Math.max(until, this.paused.get(g) ?? 0));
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
  private async failed(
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
  private failedAlone(reply: Reply): End {
    this.pauseForAll(reply);
    return FAILED;
  }

  /** Makes the next batches smaller, or marks the one item that is too much by itself. */
  private async shrink(round: Round, batch: OutboxItem[], details: unknown): Promise<null> {
    const [first] = batch;
    if (batch.length === 1 && first !== undefined) {
      await this.refuse([first.id]);
      return null;
    }
    const allowed = isObject(details) ? details['allowed'] : null;
    const weight = batch.reduce((sum, item) => sum + item.weight, 0);
    if (typeof allowed === 'number') round.weight = Math.min(allowed, weight - 1);
    else round.bytes = utf8Bytes(JSON.stringify(batch.map(({ op }) => op))) >> 1;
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
    if (ids.length > 0) await this.refuse(ids);
    return ids.length > 0;
  }

  /** Marks items as invalid. */
  private refuse(ids: readonly string[]): Promise<void> {
    return this.withQueue((items) => {
      const listed = items.filter(({ id }) => ids.includes(id));
      const outboxPut = listed.map((item): OutboxItem => ({
        ...item,
        reason: 'invalid',
      }));
      return { outboxPut };
    });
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

  /** Loads the next page of a group. */
  private async load(round: Round, group: LocalGroup): Promise<End | null> {
    const { id: g } = group;
    const reply = await this.ask(round, { method: 'GET', path: pagePath(group) });
    if (reply === null) return null;
    if (reply.kind !== 'ok') return (await this.exit(reply)) ?? this.failedLoad(round, g, reply);
    const page = readPage(reply.body);
    if (page === 'newer') return this.tooOld();
    const commit =
      page === 'broken' ? null : await loadPage(this.p.store, group, page.ok).catch(() => null);
    if (page === 'broken' || commit === null) {
      this.leaveAlone(this.loadRests, g);
      return null;
    }
    const { identity } = await this.p.store.meta();
    const after = new Map((commit.groups ?? []).map((row) => [row.id, row]));
    await this.store(
      commit,
      {
        sent: new Set(),
        results: [],
        rows: rowsOn(page.ok),
        gone: new Map(),
        back: new Set(),
        seats: await this.ownSeats(),
        me: identity ?? { tag: '', account: null },
      },
      after,
    );
    round.tries.worked('page');
    round.tries.worked('answer');
    this.loadRests.delete(g);
    if (after.get(g)?.loading === null) {
      round.loaded.push(g);
      round.tries.failed('load', g);
    }
    return null;
  }

  /** Decides what a page that did not come means: mostly that this group waits and the others go on. */
  private failedLoad(round: Round, g: string, reply: Reply): End | null {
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

  /** Stores when the next round may start. */
  private async close({ status, wait, retryAfter = 0 }: End): Promise<void> {
    if (wait === 'none') return;
    const { clock, rng, store } = this.p;
    const now = clock.now();
    const { backoff } = await store.meta();
    const told = now + toldWait(retryAfter, rng);
    if (wait === 'backoff') {
      const nextAt = Math.max(told, now + waitAfter(backoff, rng));
      await store.commit({ meta: { nextAt, backoff: backoff + 1 } });
    } else if (wait === 'midnight')
      await store.commit({ meta: { nextAt: afterMidnight(now, rng) } });
    else if (wait === 'told') await store.commit({ meta: { nextAt: told } });
    else
      await store.commit({
        meta: {
          nextAt: now + GAP,
          ...(status === 'done' || status === 'waiting' ? { backoff: 0 } : {}),
        },
      });
  }

  /**
   * Sends one change under the lock, for the person who made it: nobody who came to the phone since, be
   * it the same guest with an account now, for only that person can say so.
   */
  private async sendAlone(
    op: PhoneOp,
    before: Identity | null,
    signIns: number,
  ): Promise<SendAnswer> {
    const round = this.newRound(op.g);
    await this.recall();
    let by = before;
    while (round.requests < MOST_REQUESTS) {
      const { identity } = await this.p.store.meta();
      by ??= identity;
      if (
        signIns !== this.signIns() ||
        by?.tag !== identity?.tag ||
        by?.account !== identity?.account
      )
        return { problem: 'identity' };
      const isKnown = identity !== null;
      const askable = await this.askable(round);
      const ask = [op.g].filter((g) => askable.has(g) && !this.isLeftOut(g));
      const { end, result, reply } = await this.exchange(round, ask, [], isKnown ? op : null);
      if (end !== null) return problemOf(end, reply);
      if (result === null) continue;
      if (result.status !== 409 || result.code !== 'busy') return this.settled(round, op, result);
      round.tries.failed('busy', op.g);
      if (round.tries.isOver('busy', op.g)) return { result };
      await this.p.pause?.(busyWait(this.p.rng));
    }
    return { problem: 'busy' };
  }

  /** Brings the group of a change up to date before its answer is shown. */
  private async settled(round: Round, op: PhoneOp, result: OpResult): Promise<SendAnswer> {
    while (round.requests < MOST_REQUESTS) {
      const ask = await this.nextAsk(round, []);
      if (ask !== null) {
        if ((await this.exchange(round, ask, [], null)).end !== null) break;
        continue;
      }
      const group = await this.p.store.group(op.g);
      if (group === null || group.loading === null || this.isResting(this.loadRests.get(op.g)))
        break;
      if (round.tries.isOver('load', op.g)) break;
      if ((await this.load(round, group)) !== null) break;
      if (round.loaded.length > 0) round.asks = [round.loaded.splice(0)];
    }
    if (result.status !== 409 || result.code !== 'conflict' || result.more !== 1) return { result };
    // The list was cut, so its silence proves nothing; the copy may know.
    const entity = 'e' in op ? op.e : op.g;
    const cached = await this.p.store.opsOf(op.g, entity);
    const own = cached.find(({ op_id }) => op_id === op.id);
    if (own === undefined) return { result };
    return { result: { id: op.id, status: 200, seq: own.seq, rev: own.rev, replay: 1 } };
  }

  /** Brings the next older page under the lock. */
  private async older(g: string): Promise<{ more: boolean } | { problem: string }> {
    const { store } = this.p;
    const round = this.newRound(g);
    const group = await store.group(g);
    if (group === null) return { problem: 'not_found' };
    // What is cached is of a copy that the first page may replace.
    if (group.loading === '') return { problem: 'loading' };
    const before = await lowestCached(store, group);
    if (before <= 1) return { more: false };
    const reply = await this.ask(round, { method: 'GET', path: historyPath(g, before) });
    if (reply === null) return { problem: 'identity' };
    if (reply.kind !== 'ok') {
      await this.exit(reply);
      return { problem: reply.kind === 'problem' ? reply.code : reply.kind };
    }
    const page = readHistory(reply.body);
    if (page === 'newer') {
      await this.tooOld();
      return { problem: 'refresh' };
    }
    const older = page === 'broken' ? null : await olderPage(store, group, before, page.ok);
    if (older === null) return { problem: 'invalid' };
    await store.commit(older.commit);
    return { more: older.more };
  }
}

/** A group the phone did not have: to be loaded, or made just now and pulled from its first op. */
const newGroup = (member: MembershipRow, isToLoad: boolean): LocalGroup => ({
  id: member.g,
  member,
  cursor: 0,
  epoch: member.epoch,
  group: null,
  groupAt: null,
  loading: isToLoad ? '' : null,
  sums: 'ok',
  redactions: [],
});

/** The part of a page from a group's first op to its last, with whatever is wrongly between them. */
const rowsOf = (ops: readonly OpRecord[], g: string): OpRecord[] => {
  const first = ops.findIndex(({ group_id }) => group_id === g);
  const last = ops.findLastIndex(({ group_id }) => group_id === g);
  return first < 0 ? [] : ops.slice(first, last + 1);
};

/** Why a change could not be sent, as its caller hears it. */
function problemOf(end: End, reply: Reply | null): SendAnswer {
  if (end.status === 'offline' || reply?.kind === 'offline') return { offline: true };
  if (reply?.kind === 'problem') return { problem: reply.code };
  return { problem: reply?.kind === 'blocked' ? 'blocked' : end.status };
}
