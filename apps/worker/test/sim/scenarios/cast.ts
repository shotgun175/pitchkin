import { HOT_STATEMENTS } from '@pitchkin/db';
import type {
  BootstrapReply,
  HistoryReply,
  OpResult,
  PhoneOp,
  SyncReply,
  SyncRequest,
} from '@pitchkin/engine';
import { billState } from '@pitchkin/testkit';
import {
  checkInvariants,
  checkQuiescent,
  comeToRest,
  makeWorld,
  type LogOp,
  type Order,
  type SimPhone,
  type World,
} from '@pitchkin/testkit/sync-sim';
import { expect } from 'vitest';
import type { SyncOutcome } from '../../../../web/src/lib/sync/round';
import { httpTransport } from '../../../../web/src/lib/sync/transport';
import type { Db } from '../../../src/ports/db';
import { WIDE } from '../hear';
import { SimServer, type ServerOptions } from '../server';

/** A group as a scenario speaks of it: its id, its link, and its names, that of its creator first. */
export type Party = { g: string; link: string; seats: string[] };

/** One request of a phone and what became of it. */
export type Talk = {
  phone: string;
  path: string;
  /** The body of a sync, null for any other request. */
  sync: SyncRequest | null;
  /** The answer as the server gave it, 0 and null when the request never got there. */
  status: number;
  reply: unknown;
  /** Whether the phone got that answer. */
  isHeard: boolean;
  queries: number;
};

/** A request that was a sync, with a good answer. */
export type Synced = Talk & { sync: SyncRequest; reply: SyncReply };

/** What a step of a scenario gave, what was said meanwhile, and how each round in it ended. */
export type Step<T> = { value: T; talk: Talk[]; rounds: (SyncOutcome & { phone: string })[] };

/** A write of ops that was tried: the ids of its ops, and whether it landed. */
export type Attempt = { ids: string[]; landed: boolean };

/** Notes every write of ops that the server tries on its database. */
export function noted(attempts: Attempt[]): (inner: Db) => Db {
  return (inner) => ({
    ...inner,
    batch: async (stmts) => {
      const writes = stmts.filter(({ sql }) => sql === HOT_STATEMENTS.insertOps);
      const ids = writes.flatMap(({ params }) =>
        (JSON.parse(params[0] as string) as { op_id: string }[]).map(({ op_id }) => op_id),
      );
      const attempt = { ids, landed: false };
      if (ids.length > 0) attempts.push(attempt);
      const answers = await inner.batch(stmts);
      attempt.landed = true;
      return answers;
    },
  });
}

/** Does something once, right before the server writes a batch with a certain statement in it. */
export class Cue {
  private next: { sql: string; work: () => Promise<unknown> } | null = null;

  /** Says what to do, and before which statement. */
  before(sql: string, work: () => Promise<unknown>): void {
    this.next = { sql, work };
  }

  /** Whether it was done. */
  get isOver(): boolean {
    return this.next === null;
  }

  /** Puts itself between the server and its database. */
  readonly db = (inner: Db): Db => ({
    ...inner,
    batch: async (stmts) => {
      const { next } = this;
      if (next !== null && stmts.some(({ sql }) => sql === next.sql)) {
        this.next = null;
        await next.work();
      }
      return inner.batch(stmts);
    },
  });
}

/** The phones of a scenario, on a server without the limits of a day unless told. */
export const stage = (phones: number, options: ServerOptions = {}): Promise<World> =>
  makeWorld((turns) => new SimServer(turns, { ...WIDE, ...options }), { phones });

/** Does something and tells what was said meanwhile, without looking whether the world is still right. */
export async function watch<T>(w: World, work: () => Promise<T>): Promise<Step<T>> {
  // What came before this and was not checked yet stays there for the next check.
  const [sent, ended] = [w.net.exchanges.length, w.since.rounds.length];
  const value = await work();
  const talk = w.net.exchanges.slice(sent).map(({ phone, request, answer, heard }): Talk => {
    const { path, body = '' } = request;
    return {
      phone,
      path,
      sync: path === '/api/sync' ? (JSON.parse(body) as SyncRequest) : null,
      status: answer?.status ?? 0,
      reply: answer === null ? null : (JSON.parse(answer.text) as unknown),
      isHeard: heard === 'answer',
      queries: answer?.queries ?? 0,
    };
  });
  const ends = w.since.rounds
    .slice(ended)
    .map(({ phone, outcome }) => ({ phone: phone.name, ...outcome }));
  return { value, talk, rounds: ends };
}

/** Does one step of a scenario, and checks after it everything that must be true at any moment. */
export async function step<T>(w: World, work: () => Promise<T>): Promise<Step<T>> {
  const seen = await watch(w, work);
  await checkInvariants(w);
  return seen;
}

/** Does several things at the same moment, as one step. The order says who goes on; without one all take turns. */
export function atOnce<T>(
  w: World,
  works: readonly (() => Promise<T>)[],
  order: Order = [],
): Promise<Step<T[]>> {
  w.since.isShared = true;
  const all = works.map((work, i) => ({ label: `work ${i}`, work }));
  return step(w, () => w.stage.play(all, order));
}

/** One round of a phone. */
export const round = (w: World, phone: SimPhone): Promise<Step<boolean>> =>
  step(w, () => w.sync(phone));

/** One round of some phones, one after the other, each of which must end with nothing left to do. */
export async function rounds(w: World, ...phones: SimPhone[]): Promise<Step<boolean>[]> {
  const steps = [];
  for (const phone of phones) {
    const seen = await round(w, phone);
    expect(seen.rounds, phone.name).toMatchObject([{ status: 'done' }]);
    steps.push(seen);
  }
  return steps;
}

/** The syncs with a good answer among some requests. */
export const syncsIn = (talk: readonly Talk[]): Synced[] =>
  talk.filter((each): each is Synced => each.sync !== null && each.status === 200);

/** The requests that carried ops. */
export const sendsIn = (talk: readonly Talk[]): (Talk & { sync: SyncRequest })[] =>
  talk.filter(
    (each): each is Talk & { sync: SyncRequest } => each.sync !== null && each.sync.ops.length > 0,
  );

/** The pages that some requests loaded of a group. */
export const pagesIn = (talk: readonly Talk[], g: string): BootstrapReply[] =>
  talk
    .filter(({ path, status }) => path.includes(`${g}/bootstrap`) && status === 200)
    .map(({ reply }) => reply as BootstrapReply);

/** The pages of older ops that some requests brought of a group. */
export const olderIn = (talk: readonly Talk[], g: string): HistoryReply[] =>
  talk
    .filter(({ path, status }) => path.includes(`${g}/history`) && status === 200)
    .map(({ reply }) => reply as HistoryReply);

/** What the server said to an op, each time it was asked. */
export const resultsOf = (talk: readonly Talk[], id: string): OpResult[] =>
  syncsIn(talk).flatMap(({ reply }) => reply.results.filter((result) => result.id === id));

/** Signs a phone in to the account of its owner, or of somebody else. */
export async function signIn(w: World, phone: SimPhone, login = phone.name): Promise<void> {
  expect(await phone.signIn(login)).toMatchObject({ kind: 'ok' });
  w.signedIn.set(phone.name, login);
}

/** What every op says: its id, its group and the time on the phone. */
export const base = (w: World, phone: SimPhone, g: string) => ({
  id: w.newId(),
  g,
  at: phone.clock.now(),
});

/** Has somebody with an account start a group with some free names in it, and syncs. */
export async function party(w: World, phone: SimPhone, names: number): Promise<Party> {
  const [g, link] = [w.newId(), w.newLink()];
  w.nameGroup(g);
  const [own = '', ...free] = Array.from({ length: names + 1 }, () => w.newSeat());
  const create: PhoneOp = {
    ...base(w, phone, g),
    k: 'group.create',
    s: { name: w.text(g, 'Group'), t: 'trip', cur: 'USD', simp: 0 },
    create: { kind: 'group', seat: { id: own, name: w.text(g, 'First') }, link },
  };
  await w.type(phone, create, null);
  for (const e of free) {
    const s = { name: w.text(g, 'Free'), st: 'active' };
    await w.type(phone, { ...base(w, phone, g), k: 'seat.add', e, s }, own);
  }
  await rounds(w, phone);
  return { g, link, seats: [own, ...free] };
}

/** Lets a phone into a group as one of its free names, by its link. */
export async function join(w: World, phone: SimPhone, to: Party, name: number): Promise<void> {
  const seat = to.seats[name] ?? '';
  const { value } = await step(w, () => phone.join({ group: to.g, secret: to.link, seat }));
  expect(value).toMatchObject({ kind: 'ok' });
}

/** Lets a phone into a group and brings it up to date. */
export async function letIn(w: World, phone: SimPhone, to: Party, name: number): Promise<void> {
  await join(w, phone, to, name);
  await rounds(w, phone);
}

/** The name that a phone has in a group, by its own copy. */
export const seatOn = async (phone: SimPhone, g: string): Promise<string> =>
  (await phone.memory.group(g))?.member.seat ?? '';

/** The state of a bill that the first of some names paid and all of them share. */
export const billFor = (w: World, g: string, e: string, seats: string[], tot = 1_000) =>
  billState(e, {
    d: w.text(g, 'Bill'),
    tot,
    split: { m: 'equal', in: { seats } },
    pay: [{ s: seats[0] ?? '', a: tot }],
  });

/** An op that makes a bill or changes one. */
export type BillOp = Extract<PhoneOp, { k: 'expense.put' }>;

/** Has a phone put a new bill in its queue, shared by all names of the group unless told. */
export async function queueBill(
  w: World,
  phone: SimPhone,
  { g, seats }: Party,
  tot = 1_000,
): Promise<BillOp> {
  const e = w.newId();
  const s = billFor(w, g, e, seats, tot);
  const op: BillOp = { ...base(w, phone, g), k: 'expense.put', e, b: 0, s };
  await w.type(phone, op, await seatOn(phone, g));
  return op;
}

/** What a change of a thing says about the copy it was made on. */
export async function seenOn(
  phone: SimPhone,
  g: string,
  e: string,
): Promise<{ e: string; b: number; ep: number; lastSeq: number }> {
  const [local, held] = [await phone.memory.group(g), await phone.memory.entity(g, e)];
  if (local === null || held === null) throw new Error('nothing there to change');
  return { e, b: held.rev, ep: local.epoch, lastSeq: held.lastSeq };
}

/** A change of a bill as its phone shows it, ready to be sent. */
export async function editOf(
  w: World,
  phone: SimPhone,
  { g, seats }: Party,
  e: string,
  tot: number,
): Promise<BillOp> {
  const { b, ep } = await seenOn(phone, g, e);
  const s = billFor(w, g, e, seats, tot);
  return { ...base(w, phone, g), ep, k: 'expense.put', e, b, s };
}

/** Has a phone send a change at once. */
export const send = async (w: World, phone: SimPhone, op: PhoneOp) =>
  step(w, async () => w.send(phone, op, await seatOn(phone, op.g)));

/** Sends a change that must land. */
export async function change(w: World, phone: SimPhone, op: PhoneOp): Promise<void> {
  const { value } = await send(w, phone, op);
  expect(value).toMatchObject({ result: { status: 200 } });
}

/**
 * How many ops one request brings while a group is filled, and how many of them change a bill. Each of
 * those counts 220 of the 2,500 names that a request may bring.
 */
const [POUR, CHANGED] = [50, 5];

/**
 * Puts so many ops into a group: bills, and among them changes of the bills before. The session of a phone
 * sends them, but that phone hears of them no sooner than the others.
 */
export async function pour(w: World, phone: SimPhone, to: Party, n: number): Promise<void> {
  const { g, seats } = to;
  const line = httpTransport(w.net.fetchFor(phone.name, phone.jar), '');
  const { identity } = await phone.memory.meta();
  const ep = w.ledger.groups.find(({ id }) => id === g)?.epoch ?? 0;
  await step(w, async () => {
    let last: string[] = [];
    for (let left = n; left > 0; left -= POUR) {
      const old = last.slice(0, CHANGED);
      last = Array.from({ length: Math.min(left, POUR) - old.length }, () => w.newId());
      const put = (e: string, b: 0 | 1): BillOp => ({
        ...base(w, phone, g),
        k: 'expense.put',
        e,
        s: billFor(w, g, e, seats, 1_000 + b),
        ...(b === 0 ? { b } : { b, ep }),
      });
      const body: SyncRequest = {
        tag: identity?.tag ?? null,
        account: identity?.account ?? null,
        cursors: {},
        account_seq: null,
        account_rev: null,
        client_version: '1.0.0',
        ops: [...old.map((e) => put(e, 1)), ...last.map((e) => put(e, 0))],
        diag: null,
      };
      const answer = await line.send({ method: 'POST', path: '/api/sync', body });
      if (answer.kind !== 'ok') throw new Error(answer.kind);
      const { results } = answer.body as SyncReply;
      expect(results.map(({ status }) => status)).toEqual(body.ops.map(() => 200));
    }
  });
}

/** The log of a group as the ledger has it now. */
export const logOf = (w: World, g: string): LogOp[] => [...(w.books.get(g)?.ops ?? [])];

/** The ids of the ops of a log. */
export const idsIn = (w: World, g: string): string[] => logOf(w, g).map(({ op_id }) => op_id);

/** How a phone's round shows a group: how far it is, and at which epoch. */
export async function placeOn(phone: SimPhone, g: string): Promise<[number, number] | null> {
  const local = await phone.memory.group(g);
  return local === null ? null : [local.cursor, local.epoch];
}

/** Has everybody go on until nothing is left to do, and checks every phone against the ledger. */
export async function end(w: World): Promise<void> {
  await comeToRest(w);
  await checkQuiescent(w);
}
