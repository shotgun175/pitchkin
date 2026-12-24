import { newEntityId, newShortId, type Clock, type PhoneOp, type Rng } from '@pitchkin/engine';
import type { SendAnswer, SyncClient } from '../../../apps/web/src/lib/sync/client';
import type { SyncOutcome } from '../../../apps/web/src/lib/sync/round';
import { dueAt } from '../../../apps/web/src/lib/sync/schedule';
import type { Identity } from '../../../apps/web/src/lib/sync/types';
import type { Deps } from '../../../apps/worker/src/deps';
import type { Db } from '../../../apps/worker/src/ports/db';
import type { ErrorLine } from '../../../apps/worker/src/ports/logger';
import { seededRng, type TestClock } from '../src/rng';
import { emptyAll, look, type OpRow, type Snapshot } from './ledger';
import { makeNetwork, type Network, type ServerFetch } from './network';
import { Killed, makePhone, type SimPhone } from './phone';
import { Stage } from './stage';

/** What a story needs of the server: the Worker, its database, and the parts a run of its jobs gets. */
export type Server = {
  readonly clock: TestClock;
  readonly fetch: ServerFetch;
  /** The database as it is, for the model to look at. */
  readonly ledger: Db;
  /** The same, where a write waits for its turn. */
  readonly paused: Db;
  /** What the log says went wrong since the model last looked. */
  readonly errors: ErrorLine[];
  deps(): Deps;
};

/** Something that must always be true was not. */
export class Broken extends Error {
  /** Creates the error. */
  constructor(
    readonly rule: string,
    detail: unknown,
  ) {
    super(`${rule}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
    this.name = 'Broken';
  }
}

/** Ends the story when something is not as it must be. The detail is only made then. */
export function must(ok: boolean, rule: string, detail: () => unknown): void {
  if (!ok) throw new Broken(rule, detail());
}

export type Json = Record<string, unknown>;

/** A value as text in which the order of keys does not count and a missing key is no key. */
export function flat(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(flat).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const entries = Object.entries(value).filter(([, each]) => each !== undefined);
  entries.sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, each]) => `${JSON.stringify(key)}:${flat(each)}`).join(',')}}`;
}

/** One op of a log, read. */
export type LogOp = Omit<OpRow, 'state' | 'patch'> & { state: Json; patch: Json | null };

/** Says whether a state is what is left of something deleted. */
export const isGone = (state: Json): boolean => state['del'] === 1;

/** What a bill moves, by its state alone: who paid gets, who owes gives. */
function movesOf(state: Json): [string, number][] {
  if (isGone(state)) return [];
  const sign = state['ref'] === 1 ? -1 : 1;
  const payers = state['pay'] as { s: string; a: number }[];
  const owed = Object.entries(state['owed'] as Record<string, number>);
  return [
    ...payers.map(({ s, a }): [string, number] => [s, sign * a]),
    ...owed.map(([s, a]): [string, number] => [s, -sign * a]),
  ];
}

/**
 * What a group is by its log alone. This is the model's own way to add up a log, and it shares no code with
 * the one of the app and the Worker: a mistake in theirs would be in both.
 */
export class Book {
  readonly ops: LogOp[] = [];
  /** The ops of each thing, by its id. */
  readonly things = new Map<string, LogOp[]>();
  private readonly ids = new Set<string>();
  private readonly sums = new Map<string, Map<string, number>>();

  /** Opens the book of a group. */
  constructor(readonly g: string) {}

  /** The last op of a thing. */
  last(id: string): LogOp | undefined {
    return this.things.get(id)?.at(-1);
  }

  /** The settings of the group. */
  get settings(): Json {
    return this.last(this.g)?.state ?? {};
  }

  /** Writes the next op down, which must follow the one before it. */
  add(op: LogOp): void {
    const { seq, op_id, entity_kind, entity_id, rev, prev_seq } = op;
    must(seq === this.ops.length + 1, 'gapless log', () => [seq, this.ops.length]);
    must(!this.ids.has(op_id), 'no op twice in a log', () => op.kind);
    this.ids.add(op_id);
    this.ops.push(op);
    if (entity_kind === 'event') return;
    const chain = this.things.get(entity_id) ?? [];
    const before = chain.at(-1);
    must(rev === (before?.rev ?? 0) + 1, 'revisions count up', () => [op.kind, rev, before?.rev]);
    must(prev_seq === (before?.seq ?? null), 'each op names the one before', () => op.kind);
    must(before === undefined || before.entity_kind === entity_kind, 'one kind', () => op.kind);
    this.things.set(entity_id, [...chain, op]);
    if (entity_kind !== 'expense') return;
    if (before !== undefined) this.move(before.state, -1);
    this.move(op.state, 1);
  }

  /** Adds what a bill moves, or takes it away. */
  private move(state: Json, sign: 1 | -1): void {
    const cur = String(state['cur']);
    for (const [seat, n] of movesOf(state)) {
      const row = this.sums.get(cur) ?? new Map<string, number>();
      row.set(seat, (row.get(seat) ?? 0) + sign * n);
      this.sums.set(cur, row);
    }
  }

  /** What everybody is owed, without zeros. */
  balances(): Record<string, Record<string, number>> {
    const rows = [...this.sums].map(([cur, row]) => {
      must([...row.values()].reduce((sum, n) => sum + n, 0) === 0, 'zero sum', () => cur);
      return [cur, Object.fromEntries([...row].filter(([, n]) => n !== 0))] as const;
    });
    return Object.fromEntries(rows.filter(([, row]) => Object.keys(row).length > 0));
  }
}

/** One change that somebody made on a phone, and who they were on its screen. */
export type Typed = {
  op: PhoneOp;
  phone: string;
  /** The device the server knew the phone as. */
  device: string | null;
  /** The login they were signed in with, null for a guest. */
  login: string | null;
  /** The name they had in the group; null for one who starts it. */
  seat: string | null;
  /** The bill or comment that was on the screen when it was changed, as text; null for anything else. */
  saw: string | null;
  /** Whether it waited in the queue or was sent at once. */
  how: 'queue' | 'now';
};

/** A round of the sync as it went: what came of it, and what it asked. */
export type RoundSeen = {
  phone: SimPhone;
  outcome: SyncOutcome;
  requests: number;
  /** The time on the phone when it ended. */
  at: number;
};

/** What is wrong on the line of a phone until it is mended. */
export type Trouble = {
  kind: 'writes' | 'group' | 'status' | 'balances';
  g: string | null;
  op: string | null;
  /** How many rounds the phone made since. */
  rounds: number;
};

/** What happened since the model last looked. */
export type Since = {
  rounds: RoundSeen[];
  answers: { phone: SimPhone; op: PhoneOp; answer: SendAnswer }[];
  /** Whether several things went on at once, so that what one saw may be old already. */
  isShared: boolean;
  /** Whether a request of the step was lost, doubled or failed. */
  hasMishap: boolean;
  /** The names that the server itself was told to change, as group and seat. */
  seats: Set<string>;
  /** The phones whose queue the person gave up. */
  gaveUp: Set<string>;
  /** The groups that are due to be erased. */
  due: Set<string>;
};

const nothingYet = (): Since => ({
  rounds: [],
  answers: [],
  isShared: false,
  hasMishap: false,
  seats: new Set(),
  gaveUp: new Set(),
  due: new Set(),
});

/** How a story starts. */
export type WorldOptions = {
  phones: number;
  seed?: number;
  version?: string;
};

/** The longest wait of a phone that a story sits out. After that the phone asks when it is due again. */
const PATIENCE = 660_000;

/** A server, a network and some phones, with everything the model knows of them. */
export class World {
  readonly stage: Stage;
  readonly net: Network;
  readonly phones: SimPhone[] = [];
  readonly clock: Clock & { advance(ms: number): void };
  readonly rng: Rng;
  /** The accounts by login. */
  readonly accounts = new Map<string, string>();
  /** Who signed in on each phone last, as the app was told. */
  readonly signedIn = new Map<string, string | null>();
  readonly books = new Map<string, Book>();
  readonly typed = new Map<string, Typed>();
  /** Where each op that ever landed is or was. */
  readonly landed = new Map<string, { g: string; seq: number }>();
  /** The ops whose place in a log was lost when an older ledger came back. */
  readonly undone = new Set<string>();
  /** The ops that a phone took back before it ever sent them. */
  readonly neverSent = new Set<string>();
  /** The ops that a phone let go of without sending them, each for a reason that was checked. */
  readonly letGo = new Set<string>();
  /** The most queries of a request and the most requests of a round so far. */
  readonly peak = { queries: 0, requests: 0 };
  readonly trouble = new Map<string, Trouble>();
  /** The groups, by phone, whose balances a phone was lied to about: it loads such a group anew. */
  readonly misled = new Set<string>();
  /** The groups that are being erased, each with its head when that began: nothing lands there anymore. */
  readonly erased = new Map<string, number>();
  /** The groups whose time the story let run out, each with when it was deleted. */
  readonly overdue = new Map<string, number>();
  /** How often each command did something. */
  readonly tally = new Map<string, number>();
  /** The word that is in every text of a group and nowhere else. */
  readonly words = new Map<string, string>();
  /** The groups each phone was ever in, and those it is in as of the last look. */
  readonly everIn = new Map<string, Set<string>>();
  readonly places = new Map<string, string[]>();
  /**
   * The groups in which an older ledger gave a guest's phone the name back that it had before its last
   * join, by phone, each with the name that the phone shows until its next round.
   */
  readonly renamed = new Map<string, Map<string, string>>();
  /** Who was on each phone at the last look, and how far it was in each group: the cursor and the epoch. */
  readonly cursors = new Map<string, { who: Identity | null; at: Map<string, [number, number]> }>();
  ledger: Snapshot;
  since = nothingYet();
  /** The shelves that have a backup. */
  readonly backups = new Set<0 | 1>();
  /** Says that an older ledger came back since the model last looked. */
  isForgotten = false;
  private count = 0;

  /** Builds a world around a server; use makeWorld. */
  constructor(
    readonly server: Server,
    stage: Stage,
    seed: number,
  ) {
    this.stage = stage;
    this.net = makeNetwork(server.fetch, stage);
    this.clock = server.clock;
    this.rng = seededRng(seed);
    this.ledger = {
      groups: [],
      seats: [],
      entities: [],
      grants: [],
      devices: [],
      counts: [],
      ops: [],
    };
  }

  /** The phone a step means. */
  phone(p: number): SimPhone {
    return this.phones[p % this.phones.length] as SimPhone;
  }

  /** A new id of a group, a thing or an op. */
  newId(): string {
    return newEntityId(this.clock, this.rng);
  }

  /** A new id of a name. */
  newSeat(): string {
    return newShortId(this.rng);
  }

  /** A new secret for a link. */
  newLink(): string {
    return `${this.newSeat()}${this.newSeat()}00`;
  }

  /** A text that only the members of a group may ever see, and that is there once. */
  text(g: string, what: string): string {
    return `${what} ${this.words.get(g) ?? ''} ${(this.count += 1)}`;
  }

  /** The word of a new group. */
  nameGroup(g: string): void {
    this.words.set(g, `zq${this.words.size}qz`);
  }

  /** The login of an account. */
  loginOf(account: string | null): string | null {
    return [...this.accounts].find(([, id]) => id === account)?.[0] ?? null;
  }

  /** Who the screen of a phone says is there: a login, or null for a guest or nobody. */
  async shownLogin(phone: SimPhone): Promise<string | null> {
    const { identity } = await phone.memory.meta();
    return identity === null
      ? (this.signedIn.get(phone.name) ?? null)
      : this.loginOf(identity.account);
  }

  /** Takes note when a phone hears that its session is over: signed out from elsewhere it keeps nothing. */
  heardOf(phone: SimPhone, code: string): void {
    if (code !== 'signed_out' && code !== 'device_revoked') return;
    this.signedIn.set(phone.name, null);
    if (code === 'device_revoked') this.since.gaveUp.add(phone.name);
  }

  /**
   * Has a phone put something new in its queue. It is of whoever is on the screen, by the name they have
   * in the group. When somebody else comes in before it is there, or the same one by another name, it is
   * of one of the two, and what the phone wrote on it says of whom: from then on it is held to that. Any
   * other mark is wrong. What the phone wrote nothing on stays that of whoever was on the screen.
   */
  async type(phone: SimPhone, op: PhoneOp, seat: string | null): Promise<void> {
    const login = await this.shownLogin(phone);
    const typed: Typed = {
      op,
      phone: phone.name,
      device: phone.device,
      login,
      seat,
      saw: null,
      how: 'queue',
    };
    this.typed.set(op.id, typed);
    try {
      const { by } = await phone.type(op);
      if (by.tag === null) return;
      const next = await this.shownLogin(phone);
      const author = this.loginOf(by.account);
      must(author === login || author === next, 'a change is of who was there', () => phone.name);
      const name = (await phone.memory.group(op.g))?.member.seat;
      // Whoever starts a group has no name in it yet, and an account needs none.
      const as = seat === null || by.seat === null ? seat : by.seat;
      must(as === seat || as === name, 'a change is by a name that was there', () => phone.name);
      this.typed.set(op.id, { ...typed, login: author, seat: as });
    } catch (error) {
      // The app was stopped before the change was in the queue: the person sees that it is not there.
      const items = await phone.memory.outbox();
      if (!items.some(({ id }) => id === op.id)) this.typed.delete(op.id);
      throw error;
    }
  }

  /** Has a phone send a change at once. */
  async send(phone: SimPhone, op: PhoneOp, seat: string | null): Promise<SendAnswer> {
    const login = await this.shownLogin(phone);
    const shown = 'e' in op ? await phone.memory.entity(op.g, op.e) : null;
    const saw = shown === null || shown.deleted ? null : flat(shown.state);
    this.typed.set(op.id, {
      op,
      phone: phone.name,
      device: phone.device,
      login,
      seat,
      saw,
      how: 'now',
    });
    const answer = await phone.send(op);
    if ('problem' in answer) this.heardOf(phone, answer.problem);
    this.since.answers.push({ phone, op, answer });
    return answer;
  }

  /**
   * One round of a phone once its last wait is over. A wait that is too long for the story is not sat out:
   * then the phone does nothing, unless the story is patient.
   */
  async sync(
    phone: SimPhone,
    o: { client?: SyncClient; isPatient?: boolean } = {},
  ): Promise<boolean> {
    const now = phone.clock.now();
    const wait = dueAt(await phone.memory.meta(), 'change', now) - now;
    if (wait > PATIENCE && o.isPatient !== true) return false;
    this.clock.advance(wait);
    const before = this.net.exchanges.length;
    const outcome = await phone.sync(o.client);
    const requests = this.net.exchanges.length - before;
    this.since.rounds.push({ phone, outcome, requests, at: phone.clock.now() });
    this.heardOf(phone, outcome.status);
    if (outcome.status === 'done') this.renamed.delete(phone.name);
    const trouble = this.trouble.get(phone.name);
    if (trouble !== undefined && outcome.status !== 'busy') trouble.rounds += 1;
    return true;
  }

  /** Forgets every log, because another ledger is in place of the one they were read from. */
  forget(): void {
    this.books.clear();
    this.erased.clear();
    this.isForgotten = true;
  }

  /** Reads what the ledger holds now, and starts to collect anew. */
  async lookAgain(): Promise<{ before: Snapshot; since: Since }> {
    const heads = new Map([...this.books].map(([g, { ops }]) => [g, ops.length]));
    const [before, { since }] = [this.ledger, this];
    this.ledger = await look(this.server.ledger, heads);
    this.since = nothingYet();
    return { before, since };
  }
}

/** Does something on a phone; when the system stops the app in the middle, it is started again. */
export async function onPhone(phone: SimPhone, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof Killed)) throw error;
  }
  if (phone.commitsLeft !== null) phone.restart();
}

/** Builds an empty world: a server without rows, and phones that nobody has touched. */
export async function makeWorld(
  makeServer: (stage: Stage) => Server,
  { phones, seed = 1, version }: WorldOptions,
): Promise<World> {
  const stage = new Stage();
  const server = makeServer(stage);
  await emptyAll(server.ledger);
  const world = new World(server, stage, seed);
  for (let p = 0; p < phones; p += 1) {
    const name = `p${p}`;
    const [account, now] = [world.newId(), server.clock.now()];
    await server.ledger.batch([
      {
        sql: 'INSERT INTO accounts (id, display_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)',
        params: [account, `Person ${p}`, now],
      },
      {
        sql: "INSERT INTO auth_links (issuer, subject, account_id, created_at) VALUES ('https://securetoken.google.com/demo-pitchkin', ?1, ?2, ?3)",
        params: [name, account, now],
      },
    ]);
    world.accounts.set(name, account);
    // Every other phone is a guest's; the first one is of somebody who starts groups.
    const start = p % 2 === 0 ? 'account' : 'guest';
    const o = { name, start, clock: server.clock, rng: seededRng(seed * 100 + p) } as const;
    world.phones.push(makePhone(world.net, version === undefined ? o : { ...o, version }));
  }
  return world;
}
