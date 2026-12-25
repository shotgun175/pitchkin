// A day of the app on the real server, to count the rows that it costs.
//
// Not in it, so the true day costs more: pages of history, sign-ups and invites, passkeys, push
// subscriptions, sign-outs, syncs that failed and are tried again, requests that are refused, the check
// of the database by each new isolate, and a group of more than 11 people. One isolate does it all:
// each further one writes its own counts of the day every 15 minutes, which are 4 to 5 rows.
import { HOT_STATEMENTS, SWEEP_STATEMENTS } from '@pitchkin/db';
import type { PhoneOp, SyncReply, SyncRequest } from '@pitchkin/engine';
import { billState, seededRng, TEST_EPOCH } from '@pitchkin/testkit';
import {
  makeNetwork,
  makePhone,
  Stage,
  type SimPhone,
  type SimRequest,
} from '@pitchkin/testkit/sync-sim';
import { expect } from 'vitest';
import { runDispatcher } from '../../src/jobs/dispatcher';
import { Usage } from '../../src/mw/usage';
import type { Db, StmtResult } from '../../src/ports/db';
import { apply } from '../helpers/apply';
import { DAY, newId, run, shared } from '../helpers/join';
import { op, seatNo } from '../helpers/plan';
import { fakeSender } from '../helpers/push';
import { fillThings } from '../helpers/reads';
import { emptyLedger } from '../helpers/signin';
import { makeLink } from '../helpers/tokens';
import { makeAccount } from '../helpers/world';
import { SimServer } from '../sim/server';

/** How many of everything there is in a day, and in the ledger when it starts. */
export type DaySize = {
  /** The people, every other one with an account, and their groups of six. */
  people: number;
  groups: number;
  /** The bills and comments a group has from before. */
  things: number;
  syncs: number;
  changes: number;
  /** The people who take a new phone, on which each of their groups is loaded. */
  newPhones: number;
  signIns: number;
  /** The minutes of the day, with a run of the dispatcher in each. */
  minutes: number;
  /** What later parts of the app add to a day. They have to be 0 until those are there. */
  notifyJobs: number;
  receipts: number;
  recurringPosts: number;
};

/** What something cost: how often it was, and the rows. */
export type Cost = { n: number; read: number; written: number };
/** What a day came to. */
export type DayCost = {
  total: Cost;
  /** By what a request or a run was for. */
  by: Record<string, Cost>;
  /** The jobs that were run, each by its kind and what became of it. */
  jobs: Record<string, number>;
  /** By the name of the statement. */
  statements: Record<string, Cost>;
  /** The ids of the changes that were made, and the results the phones heard for them. */
  changes: string[];
  results: Map<string, number[]>;
  /** The requests that did not end well, but for those that had to. */
  problems: string[];
  bootstraps: number;
  /** The changes of something that was there. */
  edits: number;
  replays: number;
  rejoined: number;
  /** How many of the changes the ledger holds. */
  stored: number;
  /** The ops that are left of the group whose 90 days ended. */
  left: number;
};

const MINUTE = 60_000;
/** The first minute of the day: midnight of a Sunday, on which also the weekly jobs run. */
export const SUNDAY = TEST_EPOCH + 3 * DAY;
/** The guests who come back by a new link. */
const GUESTS = 10;
const NAMES = new Map(
  [...Object.entries(HOT_STATEMENTS), ...Object.entries(SWEEP_STATEMENTS)].map(([name, sql]) => [
    sql as string,
    name,
  ]),
);

/** Adds a cost to a table of them. */
function add(to: Record<string, Cost>, key: string, read: number, written: number, n = 1): void {
  const cost = (to[key] ??= { n: 0, read: 0, written: 0 });
  cost.n += n;
  cost.read += read;
  cost.written += written;
}

/** A database that adds up what each statement costs. */
class Meter {
  statements: Record<string, Cost> = {};

  /** Notes the answer to a statement. */
  private note(sql: string, { rowsRead, rowsWritten }: StmtResult): void {
    add(this.statements, NAMES.get(sql) ?? sql.slice(0, 60), rowsRead, rowsWritten);
  }

  /** Puts itself between the server and its database. */
  readonly db = (inner: Db): Db => {
    const ask = async (sql: string, ...params: Parameters<Db['run']>[1][]): Promise<StmtResult> => {
      const answer = await inner.run(sql, ...params);
      this.note(sql, answer);
      return answer;
    };
    return {
      all: async <T>(sql: string, ...params: Parameters<Db['run']>[1][]) =>
        (await ask(sql, ...params)).rows as T[],
      first: async <T>(sql: string, ...params: Parameters<Db['run']>[1][]) =>
        ((await ask(sql, ...params)).rows[0] ?? null) as T | null,
      run: ask,
      batch: async (stmts) => {
        const answers = await inner.batch(stmts);
        for (const [i, answer] of answers.entries()) this.note(stmts[i]?.sql ?? '', answer);
        return answers;
      },
    };
  };
}

/** A group as the generator knows it. */
type Party = { g: string; link: string; seats: string[]; owner: SimPhone; members: SimPhone[] };

/** The world of a day: the server, its people and everything they did. */
class Generator {
  private readonly rng = seededRng(26);
  private readonly meter = new Meter();
  private readonly stage = new Stage();
  private readonly usage = new Usage();
  private readonly cronUsage = new Usage();
  private readonly push = fakeSender();
  private by: Record<string, Cost> = {};
  private readonly jobs: Record<string, number> = {};
  private readonly server = new SimServer(this.stage, {
    db: this.meter.db,
    parts: {
      usage: this.usage,
      push: this.push,
      analytics: { today: () => Promise.resolve({ requests: 9, rowsRead: 9, rowsWritten: 9 }) },
    },
    hears: ({ method, route, rr, rw, status }, { body }) => {
      const ops = route === '/api/sync' ? (JSON.parse(body ?? '{}') as SyncRequest).ops.length : 0;
      add(this.by, `${method} ${route}${ops > 0 ? ' with changes' : ''}`, rr, rw);
      if (status >= 400) this.problems.push(`${method} ${route} ${status}`);
    },
  });
  private readonly net = makeNetwork(this.server.fetch, this.stage);
  private readonly phones: SimPhone[] = [];
  private readonly parties: Party[] = [];
  private readonly changes: string[] = [];
  private readonly results = new Map<string, number[]>();
  private readonly problems: string[] = [];
  private lost: SimRequest | null = null;
  private bootstraps = 0;
  private replays = 0;
  private edits = 0;
  private rejoined = 0;
  private links = 0;

  /** Makes the generator of a day of a size. */
  constructor(private readonly size: DaySize) {
    if (size.notifyJobs + size.receipts + size.recurringPosts > 0)
      throw new Error('the app has none of these yet, so the generator does not either');
  }

  /** A whole number below a limit. */
  private below(limit: number): number {
    const [n = 0] = new Uint32Array(this.rng.fill(new Uint8Array(4)).slice().buffer);
    return n % limit;
  }
  private pick<T>(from: readonly T[]): T {
    return from[this.below(from.length)] as T;
  }

  private phone(name: string, start: 'guest' | 'account'): SimPhone {
    const rng = seededRng(1_000 + this.phones.length + this.links);
    this.links += 1;
    return makePhone(this.net, { name, clock: this.server.clock, rng, start });
  }
  /** Makes a person with an account, or a guest. */
  private async person(name: string, hasAccount: boolean): Promise<SimPhone> {
    const phone = this.phone(name, hasAccount ? 'account' : 'guest');
    if (hasAccount) {
      await makeLink(await makeAccount({ name }), name);
      await this.signIn(phone);
    }
    return phone;
  }
  private async signIn(phone: SimPhone, login = phone.name): Promise<void> {
    expect(await phone.signIn(login)).toMatchObject({ kind: 'ok' });
  }

  /** Goes through what was said since the last time. */
  private listen(): void {
    for (const { request, answer } of this.net.exchanges.splice(0)) {
      if (answer === null) continue;
      const { path } = request;
      if (path.includes('/bootstrap') && !path.includes('?')) this.bootstraps += 1;
      if (path !== '/api/sync' || answer.status !== 200) continue;
      this.note(answer.text);
    }
  }
  /** Keeps what the server said to each change. */
  private note(reply: string): void {
    for (const { id, status } of (JSON.parse(reply) as SyncReply).results)
      this.results.set(id, [...(this.results.get(id) ?? []), status]);
  }
  /** Loses the answer to the next changes of a phone, which the server has stored by then. */
  private loseAnswer({ name }: SimPhone): void {
    this.net.fault(name, {
      after: (request, answer) => {
        const { ops = [] } = JSON.parse(request.body ?? '{}') as Partial<SyncRequest>;
        if (ops.length === 0) return answer;
        this.net.fault(name, null);
        this.note(answer.text);
        this.lost = request;
        throw new TypeError('no network');
      },
    });
  }
  /**
   * Sends the request whose answer got lost once more, as a browser does by itself. The phone finds its
   * change in what it pulls after that and does not ask again.
   */
  private async replay(): Promise<void> {
    if (this.lost === null) throw new Error('nothing was lost');
    const { status, text } = await this.server.fetch({ ...this.lost, ray: 'again' });
    expect(status).toBe(200);
    this.note(text);
    this.replays += 1;
  }
  /** One round of a phone, long enough after its last one. */
  private async sync(phone: SimPhone): Promise<string> {
    const { nextAt } = await phone.memory.meta();
    const now = this.server.clock.now();
    if (nextAt > now) this.server.clock.advance(nextAt - now);
    const { status } = await phone.sync();
    this.listen();
    return status;
  }
  /** Has a phone hold everything there is. */
  private async catchUp(phone: SimPhone): Promise<void> {
    expect(await this.sync(phone), phone.name).toBe('done');
  }

  /** Starts a group with free names, by the phone of somebody with an account. */
  private async party(owner: SimPhone, names: number): Promise<Party> {
    const [g, seats] = [newId(), Array.from({ length: names }, (_, i) => seatNo(i))];
    const link = `L${this.parties.length}`.padEnd(22, 'x');
    const at = this.server.clock.now();
    const [own = '', ...free] = seats;
    await owner.type({
      id: newId(),
      g,
      at,
      k: 'group.create',
      s: { name: 'Lakeside cabin', t: 'trip', cur: 'USD', simp: 0 },
      create: { kind: 'group', seat: { id: own, name: 'Ana' }, link },
    });
    for (const [i, e] of free.entries())
      await owner.type({
        id: newId(),
        g,
        at,
        k: 'seat.add',
        e,
        s: { name: `N${i}`, st: 'active' },
      });
    await this.catchUp(owner);
    const party = { g, link, seats, owner, members: [owner] };
    this.parties.push(party);
    return party;
  }
  /** Lets a phone into a group by its link. */
  private async letIn(
    phone: SimPhone,
    { g, link, seats, members }: Party,
    n: number,
  ): Promise<void> {
    const seat = seats[n] ?? '';
    expect(await phone.join({ group: g, secret: link, seat })).toMatchObject({ kind: 'ok' });
    if (!members.includes(phone)) members.push(phone);
    await this.catchUp(phone);
  }
  /** Gives a group a past, which its phones hold already. */
  private async age({ g, members }: Party): Promise<void> {
    const { things } = this.size;
    await fillThings(g, things);
    for (const phone of members) {
      const local = await phone.memory.group(g);
      if (local === null) throw new Error('no such group on the phone');
      await phone.memory.commit({ groups: [{ ...local, cursor: things }] });
    }
  }

  /**
   * Has a member change something: a new bill, which its phone puts in the queue, or unless it has to be
   * new another total of one, which the phone sends at once.
   */
  private async change(phone: SimPhone, { g, seats }: Party, isNew: boolean): Promise<void> {
    const local = await phone.memory.group(g);
    const bills = (await phone.memory.entities(g)).filter(
      (e) => e.kind === 'expense' && !e.deleted,
    );
    const isEdit = !isNew && bills.length > 0 && this.below(3) === 0;
    const old = isEdit ? this.pick(bills) : null;
    const e = old?.id ?? newId();
    const tot = 1_000 + this.below(9_000);
    const s = billState(e, {
      d: 'Dinner by the lake',
      tot,
      split: { m: 'equal', in: { seats } },
      pay: [{ s: local?.member.seat ?? '', a: tot }],
    });
    const id = newId();
    const change: PhoneOp = {
      id,
      g,
      at: phone.clock.now(),
      k: 'expense.put',
      e,
      s,
      ...(old === null ? { b: 0 } : { b: old.rev, ep: local?.epoch ?? 0 }),
    };
    this.changes.push(id);
    if (old === null) {
      await phone.type(change);
      return;
    }
    expect(await phone.send(change)).toMatchObject({ result: { status: 200 } });
    this.edits += 1;
    this.listen();
  }

  /** Has the people, their groups and the past of those, before the day. */
  private async prepare(): Promise<{ story: Party }> {
    const { people, groups, minutes } = this.size;
    for (let i = 0; i < people; i += 1) this.phones.push(await this.person(`p${i}`, i % 2 === 0));
    const owners = this.phones.filter((_, i) => i % 2 === 0).slice(0, Math.ceil(groups / 2));
    const others = this.phones.filter((phone) => !owners.includes(phone));
    for (let i = 0; i < groups; i += 1) await this.party(this.pick0(owners, i), 6);
    // Everybody is in two groups, or in the only one.
    for (let i = 0; i < others.length * Math.min(2, groups); i += 1) {
      const party = this.pick0(this.parties, i);
      await this.letIn(this.pick0(others, i), party, party.members.length);
    }
    const teller = await this.person('teller', true);
    const story = await this.party(teller, GUESTS + 1);
    this.parties.pop();
    for (let i = 1; i <= GUESTS; i += 1)
      await this.letIn(await this.person(`guest${i}`, false), story, i);
    for (const party of [...this.parties, story]) await this.age(party);
    for (const phone of this.phones.slice(0, people)) await this.catchUp(phone);
    // A group that was deleted 90 days before some minute of the day.
    const { g, ana } = await shared();
    await fillThings(g, this.size.things);
    const deletedAt = SUNDAY - 90 * DAY + Math.floor(minutes / 8) * MINUTE;
    await apply(ana, [op('group.delete', { g, b: 1 })], { now: deletedAt });
    this.gone.push(g);
    await run(
      "UPDATE devices SET push_endpoint = 'https://web.push.apple.com/' || id, push_p256dh = 'k', push_auth = 'a'",
    );
    return { story };
  }
  private readonly gone: string[] = [];
  private pick0<T>(from: readonly T[], i: number): T {
    return from[i % from.length] as T;
  }

  /** What happens beside the ordinary syncs, once each, by its minute. */
  private events({ story }: { story: Party }): Map<number, (() => Promise<unknown>)[]> {
    const { minutes, newPhones, signIns } = this.size;
    const events = new Map<number, (() => Promise<unknown>)[]>();
    const at = (minute: number, work: () => Promise<unknown>): void => {
      events.set(minute, [...(events.get(minute) ?? []), work]);
    };
    const accounts = this.phones.filter(({ start }) => start === 'account');
    for (let i = 0; i < signIns; i += 1) {
      const known = this.pick0(accounts, i);
      at(this.below(minutes - 20), async () => {
        const phone = i < newPhones ? this.phone(`${known.name}-new`, 'account') : known;
        await this.signIn(phone, known.name);
        await this.catchUp(phone);
      });
    }
    const { g, owner, seats } = story;
    const next = 'N'.repeat(22);
    at(Math.floor(minutes / 3), async () => {
      const link = { from: story.link, to: next };
      const reset: PhoneOp = { id: newId(), g, at: owner.clock.now(), k: 'link.reset', link };
      expect(await owner.send(reset)).toMatchObject({ result: { status: 200 } });
      this.changes.push(reset.id);
      this.listen();
    });
    for (const [i, guest] of story.members.slice(1).entries())
      at(Math.floor(minutes / 3) + 1 + i, async () => {
        await this.sync(guest);
        const seat = seats[i + 1] ?? '';
        const answer = await guest.join({ group: g, secret: next, seat });
        expect(answer).toMatchObject({ kind: 'ok' });
        await this.catchUp(guest);
        this.rejoined += 1;
      });
    at(Math.floor(minutes / 2), async () => {
      await this.catchUp(owner);
      const local = await owner.memory.group(g);
      const [ep, b] = [local?.epoch ?? 0, local?.groupAt?.rev ?? 0];
      const end: PhoneOp = { id: newId(), g, at: owner.clock.now(), k: 'group.delete', ep, b };
      expect(await owner.send(end)).toMatchObject({ result: { status: 200 } });
      this.changes.push(end.id);
      this.listen();
      for (const guest of story.members.slice(1)) await this.catchUp(guest);
    });
    return events;
  }

  /** Plays the day and gives what it cost. */
  async play(): Promise<DayCost> {
    const { syncs, changes, minutes } = this.size;
    await emptyLedger();
    await run('DELETE FROM usage_daily');
    await run("DELETE FROM meta WHERE key IN ('last_run', 'alert_walk', 'refold_cursor')");
    const events = this.events(await this.prepare());
    const { clock } = this.server;
    clock.advance(SUNDAY - clock.now());
    [this.by, this.meter.statements] = [{}, {}];
    [this.bootstraps, this.replays, this.problems.length] = [0, 0, 0];
    this.usage.take();

    // The last guest is away for the whole day, and makes three of the changes meanwhile.
    const away = this.phones.at(-1) as SimPhone;
    const present = this.phones.filter((phone) => phone !== away);
    this.net.offline(away.name);
    const partiesOf = (phone: SimPhone): Party[] =>
      this.parties.filter(({ members }) => members.includes(phone));
    // Whoever changes something has opened the app before, so a change takes two of the syncs.
    const slots = Array.from({ length: syncs - changes }, (_, i) => ({
      minute: this.below(minutes - 5),
      isChange: i < changes,
      isAway: i < Math.min(3, changes),
      isLost: i === Math.min(3, changes),
    })).sort((a, b) => a.minute - b.minute);
    for (let minute = 0; minute < minutes; minute += 1) {
      const start = SUNDAY + minute * MINUTE;
      if (clock.now() < start) clock.advance(start - clock.now());
      const line = await runDispatcher(
        { ...this.server.deps(), usage: this.cronUsage },
        clock.now(),
      );
      for (const [i, job] of line.jobs.entries()) {
        const name = `${job} ${line.outcomes[i] ?? ''}`;
        this.jobs[name] = (this.jobs[name] ?? 0) + 1;
      }
      const jobs = [...new Set(line.jobs)].sort().join(' and ') || 'nothing';
      add(this.by, `run with ${jobs}`, line.rr, line.rw);
      for (const work of events.get(minute) ?? []) await work();
      for (const slot of slots.filter((each) => each.minute === minute)) {
        const phone = slot.isAway ? away : this.pick(present);
        if (slot.isAway) {
          await this.change(phone, this.pick(partiesOf(phone)), true);
          continue;
        }
        await this.catchUp(phone);
        if (!slot.isChange) continue;
        await this.change(phone, this.pick(partiesOf(phone)), slot.isLost);
        if (slot.isLost) {
          // The phone hears nothing of what the server did, and asks anew in this round or in the next.
          this.loseAnswer(phone);
          await this.sync(phone);
        }
        await this.catchUp(phone);
        if (slot.isLost) await this.replay();
      }
      if (minute === minutes - 3) {
        this.net.offline(away.name, false);
        await this.catchUp(away);
      }
    }
    return this.sum();
  }

  /** Adds everything up. */
  private async sum(): Promise<DayCost> {
    const { statements } = this.meter;
    const total: Cost = { n: 0, read: 0, written: 0 };
    for (const { n, read, written } of Object.values(statements)) {
      total.n += n;
      total.read += read;
      total.written += written;
    }
    const counted = async (sql: string, ids: string[]): Promise<number> =>
      Number((await run(sql, JSON.stringify(ids))).results[0]?.['n']);
    const left = await counted(
      'SELECT count(*) AS n FROM ops WHERE group_id IN (SELECT value FROM json_each(?1))',
      this.gone,
    );
    const stored = await counted(
      'SELECT count(*) AS n FROM ops WHERE op_id IN (SELECT value FROM json_each(?1))',
      this.changes,
    );
    const { by, jobs, changes, edits, problems, bootstraps, replays, rejoined } = this;
    return {
      total,
      by,
      jobs,
      statements,
      changes,
      results: this.results,
      problems,
      bootstraps,
      edits,
      replays,
      rejoined,
      stored,
      left,
    };
  }
}

/** Plays a day of a size and gives what it cost. The same size always gives the same day. */
export const playDay = (size: DaySize): Promise<DayCost> => new Generator(size).play();

/** A table of costs as text, the dearest first. */
export function tableOf(costs: Record<string, Cost>, most = 40): string {
  return Object.entries(costs)
    .sort(([, a], [, b]) => b.read - a.read)
    .slice(0, most)
    .map(([key, { n, read, written }]) => `${key} | ${n} | ${read} | ${written}`)
    .join('\n');
}
