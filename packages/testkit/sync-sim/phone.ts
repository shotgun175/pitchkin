import type { Clock, Join, JoinReply, PhoneOp, Rng, SessionReply } from '@pitchkin/engine';
import { SyncClient, type SendAnswer } from '../../../apps/web/src/lib/sync/client';
import { MemoryStore } from '../../../apps/web/src/lib/sync/memory-store';
import { dropQueued, enqueue, type Dropped } from '../../../apps/web/src/lib/sync/outbox';
import {
  OUTBOX_LOCK,
  SYNC_LOCK,
  type Reply,
  type Transport,
} from '../../../apps/web/src/lib/sync/ports';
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
 * the app does around the client is done here as its rules say: it holds the lock of the sync for every
 * request that changes the session, counts the sign-ins, and writes down who is here before anybody types.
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
  /** How many commits still land before the app is stopped; null for no stop. */
  commitsLeft: number | null = null;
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
    this.transport = httpTransport(net.fetchFor(o.name, this.jar), '');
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
    const kept = new Set((await this.memory.outbox()).map(({ id }) => id));
    const seats = new Map(groups.map(({ id, member }) => [id, member.seat]));
    for (const item of before)
      if (!kept.has(item.id)) this.left.push({ item, me: identity, seats });
    if (this.commitsLeft !== null) this.commitsLeft -= 1;
  }

  /** Opens another tab: a client that remembers nothing, on the same store. */
  tab(): SyncClient {
    const { clock, rng, version = '1.0.0' } = this.o;
    return new SyncClient({
      store: this.store,
      lock: this.lock,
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

  /** Sets the phone's clock right or wrong by so much. */
  skew(ms: number): void {
    this.ahead = ms;
  }

  /** One round of the sync, of the app's own tab or of another one. */
  sync(client: SyncClient = this.client): Promise<SyncOutcome> {
    return client.sync();
  }

  /** Puts something new in the queue. */
  async type(op: PhoneOp): Promise<void> {
    await this.lock.run(OUTBOX_LOCK, () => enqueue(this.store, op, this.clock.now()));
  }

  /** Takes something out of the queue again. */
  async takeBack(id: string): Promise<Dropped> {
    return (await this.lock.run(OUTBOX_LOCK, () => dropQueued(this.store, id))) as Dropped;
  }

  /** Sends a change that cannot wait. */
  send(op: PhoneOp): Promise<SendAnswer> {
    return this.client.sendNow(op);
  }

  /** Brings an older page of a group. */
  history(g: string): Promise<{ more: boolean } | { problem: string }> {
    return this.client.history(g);
  }

  /** Asks for something that changes the session, while no round is under way. */
  private async session(
    path: string,
    body: object | undefined,
    then: (reply: unknown) => Promise<void>,
  ): Promise<Reply> {
    const reply = await this.lock.run(SYNC_LOCK, async () => {
      const answer = await this.transport.send({ method: 'POST', path, body });
      if (answer.kind !== 'ok') return answer;
      this.signIns += 1;
      await then(answer.body);
      return answer;
    });
    return reply as Reply;
  }

  /** Signs in to the account of a login. Who types from now on is that person. */
  signIn(login: string): Promise<Reply> {
    return this.session('/api/auth/signin', { idToken: login, locale: 'en' }, async (reply) => {
      const { identity } = await this.memory.meta();
      const account = (reply as SessionReply).account.id;
      if (identity !== null)
        await this.store.commit({ meta: { identity: { ...identity, account } } });
    });
  }

  /** Signs out by hand, which leaves nothing on the phone. */
  signOut(): Promise<Reply> {
    return this.session('/api/auth/signout', undefined, () => this.store.commit({ wipe: 'all' }));
  }

  /** Joins a group by its link. A name that is another one than before is stored before anybody types. */
  join(input: Omit<Join, 'locale'>): Promise<Reply> {
    return this.session('/api/join', { ...input, locale: 'en' }, async (reply) => {
      const { group: g, seat } = reply as JoinReply;
      const group = await this.memory.group(g);
      if (group !== null)
        await this.store.commit({ groups: [{ ...group, member: { ...group.member, seat } }] });
    });
  }
}

/** Takes a phone out of its box. */
export const makePhone = (net: Network, o: PhoneOptions): SimPhone => new SimPhone(net, o);
