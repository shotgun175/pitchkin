import type {
  Clock,
  Join,
  JoinReply,
  PhoneOp,
  Rng,
  SessionReply,
  SyncReply,
  SyncRequest,
} from '@pitchkin/engine';
import { SyncClient, type SendAnswer } from '../../../apps/web/src/lib/sync/client';
import { MemoryStore } from '../../../apps/web/src/lib/sync/memory-store';
import { dropQueued, enqueue, retry, type Dropped } from '../../../apps/web/src/lib/sync/outbox';
import { OUTBOX_LOCK, type Reply, type Transport } from '../../../apps/web/src/lib/sync/ports';
import type { SyncOutcome } from '../../../apps/web/src/lib/sync/round';
import { httpTransport } from '../../../apps/web/src/lib/sync/transport';
import type {
  Commit,
  Identity,
  LocalStore,
  OutboxItem,
} from '../../../apps/web/src/lib/sync/types';
import type { TestClock } from '../src/rng';
import type { Jar, Network } from './network';
import { StageLock } from './stage';

/** Thrown where the phone's system stops the app: nothing after it happens. */
export class Killed extends Error {
  /** Creates the error. */
  constructor() {
    super('the app was stopped');
    this.name = 'Killed';
  }
}

/** How a phone starts: as a stranger with a link, or as somebody who has an account to sign in to. */
export type PhoneOptions = {
  name: string;
  /** The server's clock, which the phone's follows, right or wrong. */
  clock: TestClock;
  rng: Rng;
  start: 'guest' | 'account';
  version?: string;
};

/** An item that left the queue, with who was here then and the names they had. */
export type Left = { item: OutboxItem; me: Identity | null; seats: Map<string, string> };

/**
 * A phone: the real client over a store in memory, a browser's cookies, and tabs that share both. What
 * the app does around the client is done here as its rules say: every request that can change who is here
 * goes through the client, which stores that before anybody types, and the sign-ins are counted.
 */
export class SimPhone {
  readonly name: string;
  readonly start: 'guest' | 'account';
  readonly memory = new MemoryStore();
  readonly jar: Jar = { cookie: null };
  readonly clock: Clock;
  readonly lock: StageLock;
  /** Everything that ever left the queue. */
  readonly left: Left[] = [];
  /** The files whose bytes the store was told to forget. */
  readonly droppedFiles: string[] = [];
  /** How many commits still land before the app is stopped; null for no stop. */
  commitsLeft: number | null = null;
  /**
   * Whether the phone asked for something that can change who is here and does not know how it ended. The
   * model counts it by what the phone heard, whatever the client makes of it.
   */
  isUnsure = false;
  /**
   * Whether it is about to ask such a thing, and the request has not left yet. What is typed then is still
   * that of whoever was here, but the client may already have its mark and be careful with it.
   */
  isAboutToAsk = false;
  /** The device that the phone was when it last heard who is here; a cookie may be newer than that. */
  toldDevice: string | null = null;
  /** Whether somebody was on the phone at any time. */
  wasSomebodys = false;
  /** Hears every answer to a sync that reaches the phone. */
  hears: (reply: SyncReply) => Promise<void> = () => Promise.resolve();
  /** How long the client waited inside its rounds. */
  readonly pauses: number[] = [];
  private client: SyncClient;
  private readonly transport: Transport;
  private signIns = 0;
  private ahead = 0;

  /** Takes a phone out of its box; use makePhone. */
  constructor(
    private readonly net: Network,
    private readonly o: PhoneOptions,
  ) {
    this.name = o.name;
    this.start = o.start;
    this.clock = { now: () => o.clock.now() + this.ahead };
    this.lock = new StageLock(net.stage);
    const line = httpTransport(net.fetchFor(o.name, this.jar), '');
    this.transport = {
      send: async (r) => {
        const reply = await line.send(r);
        if (r.path !== '/api/sync' || reply.kind !== 'ok') return reply;
        this.isUnsure = false;
        await this.hears(reply.body as SyncReply);
        this.toldDevice = this.device;
        return reply;
      },
    };
    this.client = this.tab();
  }

  /** The store as the app sees it: each commit waits for its turn, and the app may be stopped there. */
  readonly store: LocalStore = {
    meta: () => this.memory.meta(),
    groups: () => this.memory.groups(),
    group: (id) => this.memory.group(id),
    seats: (g) => this.memory.seats(g),
    entity: (g, id) => this.memory.entity(g, id),
    entities: (g) => this.memory.entities(g),
    ops: (g, o) => this.memory.ops(g, o),
    opsOf: (g, id) => this.memory.opsOf(g, id),
    outbox: () => this.memory.outbox(),
    events: (o) => this.memory.events(o),
    commit: (c) => this.commit(c),
  };

  /** Commits a change, unless the app is stopped by now, and keeps what leaves the queue with it. */
  private async commit(c: Commit): Promise<void> {
    await this.net.stage.schedule(Promise.resolve(), `${this.name} stores`);
    if (this.commitsLeft === 0) throw new Killed();
    const { identity } = await this.memory.meta();
    const groups = await this.memory.groups();
    const before = await this.memory.outbox();
    await this.memory.commit(c);
    this.wasSomebodys ||= identity !== null || (await this.memory.meta()).identity !== null;
    const kept = new Set((await this.memory.outbox()).map(({ id }) => id));
    const seats = new Map(groups.map(({ id, member }) => [id, member.seat]));
    for (const item of before)
      if (!kept.has(item.id)) this.left.push({ item, me: identity, seats });
    this.droppedFiles.push(...(c.dropFiles ?? []));
    if (this.commitsLeft !== null) this.commitsLeft -= 1;
  }

  /**
   * Opens another tab: a client that remembers nothing, on the same store. A browser that shares no locks
   * gives each tab its own.
   */
  tab(lock = this.lock): SyncClient {
    const { clock, rng, version = '1.0.0' } = this.o;
    return new SyncClient({
      store: this.store,
      lock,
      transport: this.transport,
      clock: this.clock,
      rng,
      version,
      signIns: () => this.signIns,
      pause: async (ms) => {
        this.pauses.push(ms);
        clock.advance(ms);
        await this.net.stage.schedule(Promise.resolve(), `${this.name} waited`);
      },
    });
  }

  /** The device that the server knows this phone as now, by its cookie; null without one. */
  get device(): string | null {
    return this.jar.cookie?.split('.')[0] ?? null;
  }

  /** Starts the app again after it was stopped or closed. */
  restart(): void {
    this.commitsLeft = null;
    this.client = this.tab();
  }

  /** Starts the app again as another version of itself. */
  update(version: string): void {
    this.o.version = version;
    this.restart();
  }

  /** Sets the phone's clock right or wrong by so much. */
  skew(ms: number): void {
    this.ahead = ms;
  }

  /** One round of the sync, of the app's own tab or of another one. */
  sync(client: SyncClient = this.client): Promise<SyncOutcome> {
    return client.sync();
  }

  /**
   * Puts something new in the queue, and gives it as it waits there. Whoever wants to know who was here at
   * that very moment can look right before: until the change is there nothing else goes on.
   */
  async type(op: PhoneOp, look?: () => Promise<void>): Promise<OutboxItem> {
    const put = async (): Promise<OutboxItem> => {
      await look?.();
      return enqueue(this.store, op, this.clock.now());
    };
    return (await this.lock.run(OUTBOX_LOCK, put)) as OutboxItem;
  }

  /** Takes something out of the queue again. */
  async takeBack(id: string): Promise<Dropped> {
    return (await this.lock.run(OUTBOX_LOCK, () => dropQueued(this.store, id))) as Dropped;
  }

  /** Lets something that was refused wait again, and says whether it does. */
  async retry(id: string): Promise<boolean> {
    return (await this.lock.run(OUTBOX_LOCK, () => retry(this.store, id))) === true;
  }

  /** Sends a change that cannot wait. */
  send(op: PhoneOp): Promise<SendAnswer> {
    return this.client.sendNow(op);
  }

  /** Brings an older page of a group. */
  history(g: string): Promise<{ more: boolean } | { problem: string }> {
    return this.client.history(g);
  }

  /** Sends a sync past the client, as an app would that has a fault. The phone makes nothing of the answer. */
  async ask(body: SyncRequest): Promise<Reply> {
    return httpTransport(this.net.fetchFor(this.name, this.jar), '').send({
      ...{ method: 'POST', path: '/api/sync', body },
    });
  }

  /** Asks for something that changes who is here. The client stores what the answer says of it. */
  private async session(path: string, body?: object): Promise<Reply> {
    let reply: Reply = { kind: 'offline' };
    let isStillUnsure = true;
    this.isAboutToAsk = true;
    const asking = this.client.changeWho(async () => {
      const wasUnsure = this.isUnsure;
      this.isAboutToAsk = false;
      this.isUnsure = true;
      reply = await this.transport.send({ method: 'POST', path, body });
      // An error of the server may have come after it did its part.
      if (reply.kind === 'problem' && reply.status < 500) {
        isStillUnsure = wasUnsure;
        return 'refused';
      }
      if (reply.kind !== 'ok') return undefined;
      this.signIns += 1;

      const answer = body === undefined ? null : (reply.body as JoinReply | SessionReply);
      // A guest whose question before this one was not heard may have another name in any group.
      isStillUnsure = wasUnsure && answer !== null && answer.me.account === null;
      return answer;
    });
    await asking.finally(() => {
      this.isAboutToAsk = false;
    });
    // Not when the app was stopped before it stored the answer.
    this.isUnsure = isStillUnsure;
    if ((reply as Reply).kind === 'ok') this.toldDevice = this.device;
    return reply;
  }

  /** Signs in to the account of a login. Who types from now on is that person. */
  signIn(login: string): Promise<Reply> {
    return this.session('/api/auth/signin', { idToken: login, locale: 'en' });
  }

  /** Makes an account for a new login by an invite, and signs in to it. */
  signUp(invite: { id: string; secret: string }, login: string): Promise<Reply> {
    const body = { invite, idToken: login, displayName: `Person ${login}`, locale: 'en' };
    return this.session('/api/auth/signup', body);
  }

  /** Signs out by hand, which leaves nothing on the phone. */
  signOut(): Promise<Reply> {
    return this.session('/api/auth/signout');
  }

  /** Joins a group by its link. */
  join(input: Omit<Join, 'locale'>): Promise<Reply> {
    return this.session('/api/join', { ...input, locale: 'en' });
  }
}

/** Takes a phone out of its box. */
export const makePhone = (net: Network, o: PhoneOptions): SimPhone => new SimPhone(net, o);
