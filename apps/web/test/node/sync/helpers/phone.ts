import type { Clock, PhoneOp, SeatState, SyncReply, SyncRequest } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { SyncClient, type SyncPorts } from '../../../../src/lib/sync/client';
import { MemoryLock, MemoryStore } from '../../../../src/lib/sync/memory-store';
import type { Reply, Transport } from '../../../../src/lib/sync/ports';
import { enqueue } from '../../../../src/lib/sync/outbox';
import type { Commit, Identity, LocalStore, OutboxItem } from '../../../../src/lib/sync/types';
import { G, OTHER_TAG, seat, TAG, uuid } from './make';
import { LedgerServer, type Session } from './server';

/** A request as a phone sent it. */
export type Request = { method: string; path: string; body?: unknown };

/** Thrown when a test stops the app in the middle. */
export class Killed extends Error {}

/** A phone in a test: its store, its cookie, what it sent, and the ways it can go wrong. */
export class Phone {
  memory = new MemoryStore();
  readonly lock = new MemoryLock();
  readonly requests: Request[] = [];
  readonly clock = testClock(TEST_EPOCH);
  /** How long the client waited inside its rounds. */
  readonly pauses: number[] = [];
  session: Session | null;
  signIns = 0;
  version = '1.0.0';
  /** Answers in place of the server, or lets a request through with null. Taken in order. */
  readonly script: ((r: Request) => Reply | null)[] = [];
  /** Sees every request before the server does; an answer takes the server's place. */
  before: (r: Request) => Reply | null = () => null;
  /** Sees every answer of the server, and may change it, or lose it. */
  after: (r: Request, reply: Reply) => Reply = (_r, reply) => reply;
  /** How many commits still land before the app is stopped; null for no stop. */
  commitsLeft: number | null = null;
  /** How many commits landed. */
  commits = 0;
  /** Every item that left the queue, with who was here then. */
  readonly dropped: { item: OutboxItem; me: Identity | null; seats: Map<string, string> }[] = [];
  client: SyncClient;
  private readonly server: LedgerServer | null;
  private readonly more: Partial<SyncPorts>;

  constructor(server: LedgerServer | null, session: Session | null, more: Partial<SyncPorts> = {}) {
    this.server = server;
    this.session = session;
    this.more = more;
    this.client = this.start();
  }

  /** The store as the client sees it: it stops the app after so many commits. */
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
    commit: async (c: Commit) => {
      if (this.commitsLeft === 0) throw new Killed();
      const { identity } = await this.memory.meta();
      const groups = await this.memory.groups();
      const seats = new Map(groups.map(({ id, member }) => [id, member.seat]));
      for (const item of await this.memory.outbox())
        if (c.outboxDel?.includes(item.id)) this.dropped.push({ item, me: identity, seats });
      await this.memory.commit(c);
      this.commits += 1;
      if (this.commitsLeft !== null) this.commitsLeft -= 1;
    },
  };

  private readonly transport: Transport = {
    send: async (r) => {
      // What goes over the wire shares nothing with either side.
      const request = JSON.parse(JSON.stringify(r)) as Request;
      this.requests.push(request);
      await Promise.resolve();
      const instead = this.script.shift()?.(request) ?? this.before(request);
      if (instead !== null) return instead;
      if (this.server === null) throw new Error('no answer left');
      return this.after(request, this.server.handle(this.session, request, this.clock.now()));
    },
  };

  /** Another tab, or the app after a restart: a client that remembers nothing, on the same store. */
  start(): SyncClient {
    this.commitsLeft = null;
    this.client = new SyncClient({
      store: this.store,
      lock: this.lock,
      transport: this.transport,
      clock: this.clock as Clock,
      rng: seededRng(1),
      version: this.version,
      signIns: () => this.signIns,
      pause: (ms) => {
        this.pauses.push(ms);
        this.clock.advance(ms);
        return Promise.resolve();
      },
      ...this.more,
    });
    return this.client;
  }

  /** The syncs it sent. */
  get syncs(): SyncRequest[] {
    return this.requests
      .filter(({ path }) => path === '/api/sync')
      .map(({ body }) => body as SyncRequest);
  }

  /** The other paths it asked, in order. */
  get reads(): string[] {
    return this.requests.filter(({ path }) => path !== '/api/sync').map(({ path }) => path);
  }
}

/** Changes a reply to a sync on its way. */
export function edited(reply: Reply, change: (body: SyncReply) => void): Reply {
  if (reply.kind !== 'ok') return reply;
  const body = JSON.parse(JSON.stringify(reply.body)) as SyncReply;
  change(body);
  return { kind: 'ok', body };
}

/** The person whose phone it mostly is, and two others who may hold it later. */
export const ANA: Session = { tag: TAG, account: uuid('account', 1) };
export const BRUNO: Session = { tag: OTHER_TAG, account: uuid('account', 2) };
export const GUEST: Session = { tag: TAG, account: null };

/** A server with one group of Ana and Bruno, and Ana's phone, which has not synced yet. */
export function world(more: Partial<SyncPorts> = {}): { server: LedgerServer; phone: Phone } {
  const server = new LedgerServer();
  addShared(server, G);
  return { server, phone: new Phone(server, ANA, more) };
}

/** Adds a group that Ana and Bruno are both in, Ana as seat 1. */
export function addShared(server: LedgerServer, g: string): void {
  const names = { [seat(1)]: 'Ana', [seat(2)]: 'Bruno' };
  server.addGroup(g, names, { [`a:${ANA.account}`]: seat(1), [`a:${BRUNO.account}`]: seat(2) });
}

/** Puts ops in a phone's queue, as the app does. */
export async function type(phone: Phone, ...ops: PhoneOp[]): Promise<void> {
  for (const op of ops) await enqueue(phone.memory, op, phone.clock.now());
}

/** A problem for the whole request, whatever the phone asked. */
export const answers = (reply: Reply) => (): Reply => reply;

/** Says whether a request carries ops. */
export const hasOps = (r: Request): boolean =>
  r.path === '/api/sync' && (r.body as SyncRequest).ops.length > 0;

/** What a phone holds of a group, in the shape of the server's fold, to compare the two. */
export async function copyOf(phone: Phone, g: string): Promise<unknown> {
  const group = await phone.memory.group(g);
  const seats = await phone.memory.seats(g);
  const entities = await phone.memory.entities(g);
  return {
    cursor: group?.cursor,
    group: group?.group,
    groupAt: group?.groupAt,
    seats: seats.map(({ id, name, st, rev }) => ({ id, name, st, rev })).sort(byId),
    entities: entities
      .map(({ id, rev, lastSeq, state }) => ({ id, rev, lastSeq, state }))
      .sort(byId),
  };
}

/** The same of the server. */
export function truthOf(server: LedgerServer, g: string): unknown {
  const fold = server.fold(g);
  return {
    cursor: fold.headSeq,
    group: fold.group?.state,
    groupAt: fold.group && { rev: fold.group.rev, seq: fold.group.lastSeq },
    seats: [...fold.seats]
      .map(([id, { state, rev }]) => {
        const { name, st } = state as SeatState;
        return { id, name, st, rev };
      })
      .sort(byId),
    entities: [...fold.entities]
      .map(([id, { rev, lastSeq, state }]) => ({ id, rev, lastSeq, state }))
      .sort(byId),
  };
}

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);
