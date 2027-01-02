import {
  SYNC_LIMITS,
  type Clock,
  type GoneReason,
  type GroupFold,
  type JoinReply,
  type MembershipRow,
  type OpRecord,
  type OpResult,
  type PhoneOp,
  type Rng,
  type SessionReply,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { addTo, agrees, bareMember, canRead, foldOf, pull, typedEntity, typedSeats } from './apply';
import { loadPage, pagePath, rowsOn } from './bootstrap';
import { historyPath, lowestCached, olderPage } from './history';
import { BATCH_LIMITS, isNobodys, nextBatch, readSeen } from './outbox';
import { OUTBOX_LOCK, SYNC_LOCK, type Lock, type Reply, type Transport } from './ports';
import { isMe, isOlder, readHistory, readPage, readSync, rowsIn } from './reply';
import {
  DONE,
  FAILED,
  LEFT,
  newRound,
  startOver,
  type End,
  type Round,
  type SyncOutcome,
} from './round';
import { afterMidnight, busyWait, GAP, toldWait, waitAfter } from './schedule';
import { settle, unowned, type Answer, type Settled } from './settle';
import { Trouble } from './trouble';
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
  /** Is called once it is stored who has come in, by whatever way, while nobody else can change that. */
  welcomed?: () => void;
  /** Waits. Without it a change the server was too busy for is sent again at once. */
  pause?: (ms: number) => Promise<void>;
  /**
   * The queued changes that somebody gave up to come in. After an answer that was lost only the server can
   * say whether that worked, so a round sends none of them.
   */
  givenUp?: {
    /** The ids of those that are still in the queue. */
    ids: () => readonly string[];
    /**
     * Hears who is here once the server has said so, null for nobody, before anything more is sent or given
     * up. It takes those out of the queue that go. When it rejects, the round ends.
     */
    decide: (me: Identity | null) => Promise<void>;
  };
};

/** The answer to a change that was sent at once. */
export type SendAnswer = { result: OpResult } | { offline: true } | { problem: string };

/** The most requests of one round. */
const MOST_REQUESTS = 50;
/** How long an app that is too old waits before it asks again. */
const REFRESH = 3_600_000;
/** The most violations a sync may report, in all and by directive. */
const MOST_VIOLATIONS = 1_000;
/** What was sent, to read the answer by. */
type Sent = {
  round: Round;
  meta: SyncMeta;
  stored: ReadonlyMap<string, LocalGroup>;
  ask: string[];
  body: SyncRequest;
  batch: OutboxItem[];
};

/** Says whether the person who is here now may finish what the one before began. */
const isSamePerson = (before: Identity, now: Identity | null): boolean =>
  now !== null &&
  now.tag === before.tag &&
  (before.account === null || before.account === now.account);

/** A report of nothing. */
const NOTHING: NonNullable<SyncRequest['diag']> = Object.freeze({ csp: 0, dirs: {}, sums: 0 });

/** Cuts a count to what the server takes. */
const capped = (n: number): number => Math.min(Math.max(Math.trunc(n), 0), MOST_VIOLATIONS);

/** Says whether all the phone knows of a group is its own name there, as after a join. */
const isPlace = ({ group, loading, member }: LocalGroup): boolean =>
  group === null && loading === '' && member.head_seq === 0;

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
  /** The head of each group whose balances were compared, so each is compared once. */
  private readonly compared = new Map<string, string>();
  /** Whose groups and items the memory above is of. */
  private rememberedFor: Identity | null = null;
  /** What went wrong on the phone and no answer has acknowledged yet. */
  private readonly trouble: Trouble;
  private diag: NonNullable<SyncRequest['diag']> = NOTHING;

  /** Creates a client that remembers nothing; what matters is in the store. */
  constructor(p: SyncPorts) {
    this.p = p;
    const { clock, rng } = p;
    this.trouble = new Trouble({ clock, rng, refuse: (ids) => this.refuse(ids) });
  }

  /**
   * One full round: sends what waits, pulls every page, and loads what has to be loaded. It rejects with
   * what the store threw, when the store takes no more; the wait for the next round is stored if it can be.
   */
  async sync(): Promise<SyncOutcome> {
    const work = async (): Promise<SyncOutcome> => {
      const round = newRound(null, this.signIns());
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
   * answer speaks of. The change goes out only for the person who was here when it was made, and under the
   * name they had. When nobody can say who is here, a request without the change asks first.
   *
   * One id stands for one content: the same change may be sent again under its id, but one that the person
   * has edited since needs a new id, for the server and the phone take the id for that of the first.
   */
  async sendNow(op: PhoneOp): Promise<SendAnswer> {
    // The count comes first: a sign-in while the store is read is then seen as one.
    const signIns = this.signIns();
    const before = (await this.p.store.meta()).identity;
    const seat = (await this.p.store.group(op.g))?.member.seat ?? null;
    const send = (): Promise<SendAnswer> => this.sendAlone(op, before, seat, signIns);
    const answer = await this.p.lock.run(SYNC_LOCK, send);
    return answer === 'taken' ? { problem: 'busy' } : answer;
  }

  /**
   * Does what can change who is on the phone: a join, a sign-in, a sign-up, a sign-out. `ask` sends the
   * request and, once the answer is in, raises the count of sign-ins. It gives the answer, null when the
   * phone is signed out, 'refused' when the server said that it changed nothing, or undefined when nobody
   * can say, as after a lost answer or an error of the server.
   *
   * Before this resolves nobody may type. By then who is here is stored, so what is typed next is theirs,
   * and what was typed before stays with whoever made it. The lock of the sync is held from before the
   * request, because the server ends the old secret before its answer arrives; so the caller must not
   * hold it. After an answer that was lost only the server knows who the phone is. The store remembers
   * from before the request that it was asked, and what is typed from then on is in doubt until the next
   * good round: it is sent if the same person has the same name still, and else it is nobody's.
   */
  async changeWho<T extends JoinReply | SessionReply | 'refused' | null | undefined>(
    ask: () => Promise<T>,
  ): Promise<T> {
    const work = async (): Promise<T> => {
      const { asked } = await this.p.store.meta();
      if (!asked) await this.withQueue(() => ({ meta: { asked: true } }));
      const answer = await ask();
      if (answer === null) await this.wipe('all');
      else if (answer === 'refused') {
        // It says nothing of the question before this one.
        if (!asked) await this.withQueue(() => ({ meta: { asked: false } }));
      } else if (answer !== undefined && isMe(answer.me)) await this.welcome(answer, asked);
      return answer;
    };
    // Whoever waits for a lock gets it, so this is never 'taken'.
    return (await this.p.lock.run(SYNC_LOCK, work)) as T;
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
    if (round.isConfirmed) {
      await this.p.givenUp?.decide((await this.p.store.meta()).identity);
      await this.discard(round);
    }
    const batch = await this.nextOps(round);
    round.asks ??= await this.asksOf(round);
    const ask = await this.nextAsk(round, batch);
    if (ask !== null) return (await this.exchange(round, ask, batch, null)).end;
    if (round.hunt !== 'none') {
      round.hunt = 'none';
      return null;
    }
    if (this.trouble.resumeHunt(round)) return null;
    const toLoad = (await this.p.store.groups()).filter(
      ({ id, loading }) => loading !== null && !this.trouble.isLoadToWait(id),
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
    if (groups.some(({ id, loading }) => loading !== null || this.trouble.isLeftOut(id)))
      return true;
    if (identity === null) return false;
    const seen = await readSeen(store);
    // What nobody can say the owner of was never sent, whether or not a round can do anything for it.
    if (seen.items.some((item) => isNobodys(item, seen))) return true;
    return nextBatch([...seen.items], identity, seen.seats, BATCH_LIMITS).send.length > 0;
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
    if (own.size > 0) return [...own].filter((g) => askable.has(g) && !this.trouble.isLeftOut(g));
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
    return isGoodCopy(group) && this.trouble.isLoadToWait(group.id);
  }

  /** All groups in requests of 500 at most, the ones that failed lately each by itself at the end. */
  private async asksOf({ only }: Round): Promise<string[][]> {
    if (only !== null) return [[only]];
    const ids = (await this.p.store.groups()).map(({ id }) => id);
    const well = ids.filter((id) => !this.trouble.isDoubtful(id) && !this.trouble.isLeftOut(id));
    const asks: string[][] = [];
    for (let at = 0; at < well.length; at += SYNC_LIMITS.groupsPerRequest)
      asks.push(well.slice(at, at + SYNC_LIMITS.groupsPerRequest));
    const back = ids.filter((id) => this.trouble.isDoubtful(id) && !this.trouble.isLeftOut(id));
    return [...asks, ...back.map((id) => [id])];
  }

  /** The ops the next request takes. */
  private async nextOps(round: Round): Promise<OutboxItem[]> {
    const { identity } = await this.p.store.meta();
    if (identity === null || round.failed !== null || round.hunt !== 'none') return [];
    const { trouble } = this;
    if (trouble.isPaused('')) return [];
    const givenUp = this.p.givenUp?.ids() ?? [];
    const items = (await this.p.store.outbox())
      .filter(({ g }) => !trouble.isPaused(g) && !round.tries.isOver('busy', g))
      .map((item): OutboxItem => {
        // A guest who signs in keeps the tag, so only the server can say that this is still the guest.
        const isAGuests = item.by.account === null && !round.isConfirmed;
        const mustWait = isAGuests || trouble.isAside(item.id) || givenUp.includes(item.id);
        // As if it were refused, so that what needs it waits too.
        return mustWait ? { ...item, reason: 'invalid' } : item;
      });
    const seats = await this.ownSeats();
    const limits = {
      ...BATCH_LIMITS,
      ops: trouble.opsAtMost,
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
    startOver(round, this.signIns());
    return null;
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
    if (!this.trouble.mayHunt(round)) return { end: FAILED, result: null, reply: null };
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
        (await this.exit(reply, round)) ??
        (op === null
          ? await this.trouble.failed(round, ask, batch, reply)
          : this.trouble.failedAlone(reply));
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

  /**
   * Ends the session on the phone when the server says that it is over. No other code does. A device that
   * is signed out for good keeps nothing, and the person has to be told of it, for it may have been done
   * from elsewhere: so all that waited is counted.
   */
  private async exit(reply: Reply, round: Round): Promise<End | null> {
    // Another request of this page has heard that, and the app does the rest.
    if (reply.kind === 'ended') return { status: 'busy', wait: 'none' };
    if (reply.kind !== 'problem' || reply.status !== 401) return null;
    if (reply.code !== 'device_revoked' && reply.code !== 'signed_out') return null;
    await this.p.givenUp?.decide(null);
    if (reply.code === 'device_revoked') {
      round.outcome.discarded += await this.wipe('all');
      return { status: 'device_revoked', wait: 'none' };
    }
    await this.wipe('keepOutbox');
    return { status: 'signed_out', wait: 'none' };
  }

  /**
   * Empties the store, but for the queue if it is to stay, and for the count of what was given up. It
   * gives how much goes now, whether it waited or was refused.
   */
  private async wipe(wipe: 'all' | 'keepOutbox'): Promise<number> {
    let lost = 0;
    await this.withQueue(async (items) => {
      if (wipe === 'all') lost = items.length;
      const discarded = (await this.p.store.meta()).discarded + lost;
      const outboxPut = wipe === 'all' ? [] : unowned(items);
      return { wipe, outboxPut, meta: { discarded, wiped: true } };
    });
    this.forget();
    return lost;
  }

  /**
   * Stores who is here, and after a join the group and the phone's name in it, in one commit. When it is
   * somebody new, what the last one had goes with it, as when an answer to a sync says so. A guest whose
   * question before this one was not heard may have another name in any group: that stays in doubt.
   */
  private async welcome(answer: JoinReply | SessionReply, wasAsked: boolean): Promise<void> {
    const { tag, account } = answer.me;
    const me: Identity = { tag, account };
    const { identity, discarded } = await this.p.store.meta();
    const isOther = identity !== null && !isSamePerson(identity, me);
    const place = 'group' in answer ? await this.placeOf(answer, isOther) : {};
    await this.withQueue((items) => ({
      ...place,
      ...(isOther ? { wipe: 'keepOutbox', outboxPut: unowned(items) } : {}),
      meta: {
        identity: me,
        asked: wasAsked && account === null,
        listed: false,
        ...(isOther ? { discarded } : {}),
      },
    }));
    this.p.welcomed?.();
    this.remember(me);
  }

  /**
   * The group of a join under the name it gave. Whoever has the link may see all of the group, so a copy
   * that is here can stay when the rest of the store goes. Without one there is only the name until the
   * next round: enough to say whose a change is. An account has its own name there only if it had it before.
   */
  private async placeOf({ group: g, seat, me }: JoinReply, isWiped: boolean): Promise<Commit> {
    const { store } = this.p;
    const held = await store.group(g);
    if (held === null) return { groups: [newGroup(bareMember(g, seat), true)] };
    const isSame = me.account !== null && held.member.seat === seat;
    const via = isSame ? held.member.via : 'guest';
    const groups = [{ ...held, member: { ...held.member, seat, via } }];
    if (!isWiped) return { groups };
    const [rows, entities, ops] = await Promise.all([
      store.seats(g),
      store.entities(g),
      store.ops(g, { limit: Number.MAX_SAFE_INTEGER }),
    ]);
    return { groups, seats: [{ g, rows }], entities, ops };
  }

  /** Forgets what is of somebody who is no longer here, also when another tab found that out. */
  private async recall(): Promise<void> {
    this.remember((await this.p.store.meta()).identity);
  }

  /** Takes note of whose groups and items the memory is of, and empties it when that is somebody new. */
  private remember(me: Identity | null): void {
    const last = this.rememberedFor;
    if (me?.tag !== last?.tag || me?.account !== last?.account) this.forget();
    this.rememberedFor = me;
  }

  /** Forgets what was remembered of the last person's groups and items. */
  private forget(): void {
    this.trouble.forget();
    this.compared.clear();
    this.rememberedFor = null;
  }

  /** Reads an answer: first whose it is, then whether this app can read it, then what it says. */
  private async take(sent: Sent, reply: SyncReply): Promise<End | null> {
    const { round, meta, batch } = sent;
    const { identity } = meta;
    const { me, config } = reply;
    if (identity !== null && !isSamePerson(identity, me)) {
      await this.wipe('keepOutbox');
      round.outcome = { discarded: 0, newOps: 0, gone: [] };
      startOver(round, this.signIns());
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
      asked: false,
      listed: true,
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
      shown: new Map([...sent.stored.values()].map(({ id, member }) => [id, member.seat])),
      me: { tag: me.tag, account: me.account },
    };
    const settled = await this.store(commit, answer, groups);
    if (identity === null) this.p.welcomed?.();
    this.remember(answer.me);

    for (const [g, key] of compared) this.compared.set(g, key);
    if (off > 0) this.diag = { ...this.diag, sums: this.diag.sums + off };
    round.outcome.newOps += newOps;
    for (const [g, why] of gone) {
      this.trouble.forgetGroup(g);
      this.compared.delete(g);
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
    this.trouble.afterOps(round, batch, settled);
    if (batch.length > 0 && settled.busy.size > 0) await this.p.pause?.(busyWait(this.p.rng));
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
      const held = stored.get(member.g);
      const had = held === undefined || isPlace(held) ? undefined : held;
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
    { round, stored, ask, batch }: Sent,
    reply: SyncReply,
    groups: ReadonlyMap<string, LocalGroup>,
    gone: ReadonlyMap<string, GoneReason>,
  ): boolean {
    round.isConfirmed = true;
    round.hasMoreEvents = reply.account?.more === true && reply.account.events.length > 0;
    this.trouble.pulled(ask);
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
      // A change made at once asks for its own group only, which says nothing of the others.
      if (round.hunt === 'none' && round.only === null) this.trouble.pullsWork();
    }
    // A group made just now, whose ops the page had no room for, and one that something of the batch
    // landed in while the question was about others.
    const isMissed = (g: string): boolean => !ask.includes(g) && !this.trouble.isLeftOut(g);
    const wrote = new Set(batch.map(({ g }) => g).filter(isMissed));
    const cut = [...groups.values()].filter(
      ({ id, loading, cursor, member }) =>
        (!stored.has(id) || wrote.has(id)) && loading === null && cursor < member.head_seq,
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

  /** Loads the next page of a group. */
  private async load(round: Round, group: LocalGroup): Promise<End | null> {
    const { id: g } = group;
    const reply = await this.ask(round, { method: 'GET', path: pagePath(group) });
    if (reply === null) return null;
    if (reply.kind !== 'ok')
      return (await this.exit(reply, round)) ?? this.trouble.failedLoad(round, g, reply);
    const page = readPage(reply.body);
    if (page === 'newer') return this.tooOld();
    const commit =
      page === 'broken' ? null : await loadPage(this.p.store, group, page.ok).catch(() => null);
    if (page === 'broken' || commit === null) {
      this.trouble.loadBroke(g);
      return null;
    }
    const { identity } = await this.p.store.meta();
    const after = new Map((commit.groups ?? []).map((row) => [row.id, row]));
    // A page says nothing of the other groups, in which the phone may have another name by now.
    const seats = new Map([[g, group.member.seat]]);
    await this.store(
      commit,
      {
        sent: new Set(),
        results: [],
        rows: rowsOn(page.ok),
        gone: new Map(),
        back: new Set(),
        seats,
        shown: seats,
        me: identity ?? { tag: '', account: null },
      },
      after,
    );
    round.tries.worked('page');
    round.tries.worked('answer');
    this.trouble.loaded(g);
    if (after.get(g)?.loading === null) {
      round.loaded.push(g);
      round.tries.failed('load', g);
    }
    return null;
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
    seat: string | null,
    signIns: number,
  ): Promise<SendAnswer> {
    const round = newRound(op.g, this.signIns());
    await this.recall();
    let by = before;
    while (round.requests < MOST_REQUESTS) {
      const { identity, asked } = await this.p.store.meta();
      const name = (await this.p.store.group(op.g))?.member.seat ?? seat;
      by ??= identity;
      if (
        signIns !== this.signIns() ||
        by?.tag !== identity?.tag ||
        by?.account !== identity?.account ||
        (seat !== null && name !== seat)
      )
        return { problem: 'identity' };
      const isKnown = identity !== null && !asked;
      const askable = await this.askable(round);
      const ask = [op.g].filter((g) => askable.has(g) && !this.trouble.isLeftOut(g));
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
      if (group === null || group.loading === null || this.trouble.isLoadToWait(op.g)) break;
      if (round.tries.isOver('load', op.g)) break;
      if ((await this.load(round, group)) !== null) break;
      if (round.loaded.length > 0) round.asks = [round.loaded.splice(0)];
    }
    // Neither proves that the change did not land: a list that was cut, nor an id that somebody used once
    // more since. The copy may know. Of an id that is taken it has two ops then; a single one is an earlier
    // try with other content, so this one did not land.
    const isCut = result.status === 409 && result.code === 'conflict' && result.more === 1;
    const isTaken = result.status === 422 && result.reason === 'id_taken';
    if (!isCut && !isTaken) return { result };
    const entity = 'e' in op ? op.e : op.g;
    const cached = await this.p.store.opsOf(op.g, entity);
    const [own, again] = cached.filter(({ op_id }) => op_id === op.id);
    if (own === undefined || (isTaken && again === undefined)) return { result };
    return { result: { id: op.id, status: 200, seq: own.seq, rev: own.rev, replay: 1 } };
  }

  /** Brings the next older page under the lock. */
  private async older(g: string): Promise<{ more: boolean } | { problem: string }> {
    const { store } = this.p;
    const round = newRound(g, this.signIns());
    const group = await store.group(g);
    if (group === null) return { problem: 'not_found' };
    // What is cached is of a copy that the first page may replace.
    if (group.loading === '') return { problem: 'loading' };
    const before = await lowestCached(store, group);
    if (before <= 1) return { more: false };
    const reply = await this.ask(round, { method: 'GET', path: historyPath(g, before) });
    if (reply === null) return { problem: 'identity' };
    if (reply.kind !== 'ok') {
      await this.exit(reply, round);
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
