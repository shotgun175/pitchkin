import { balancesOf, type PhoneOp } from '@pitchkin/engine';
import fc from 'fast-check';
import { describe, expect, inject, it } from 'vitest';
import type { SyncOutcome } from '../../../src/lib/sync/round';
import {
  dropQueued,
  enqueue,
  isWaitingFor,
  ownerOf,
  reviewList,
} from '../../../src/lib/sync/outbox';
import { OUTBOX_LOCK } from '../../../src/lib/sync/ports';
import type { OutboxItem } from '../../../src/lib/sync/types';
import { viewGroup, viewGroups } from '../../../src/lib/sync/view';
import { addBill, addComment, addSeat, bill, createGroup, G, seat, uuid } from './helpers/make';
import { copyOf, Killed, Phone, truthOf } from './helpers/phone';
import { LedgerServer, problem, type Copy, type Session } from './helpers/server';

/** What goes wrong in a round, at its nth request or commit. */
const FAULTS = [
  'none',
  'lost',
  'offline',
  'error',
  'kill',
  'late',
  'restore',
  'busy',
  'limit',
  'newer',
  'silent',
  'takeBack',
] as const;
type Fault = (typeof FAULTS)[number];

/** One thing that happens. `a` and `b` choose among whatever there is to choose from. */
type Step =
  | { do: 'bill' | 'seat' | 'comment' | 'group'; phone: number; a: number }
  | { do: 'takeBack'; phone: number; a: number }
  | { do: 'edit' | 'other' | 'remove' | 'redact' | 'rename'; phone: number; a: number }
  | { do: 'sync'; phone: number; a: number; fault: Fault }
  | {
      do: 'copy' | 'restore' | 'signOut' | 'signIn' | 'upgrade' | 'rejoin' | 'break' | 'event';
      phone: number;
      a: number;
    };

const at = { phone: fc.nat(2), a: fc.nat(99) };
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({ do: fc.constantFrom('bill', 'seat', 'comment', 'group'), ...at }),
  },
  {
    weight: 5,
    arbitrary: fc.record({
      do: fc.constantFrom('edit', 'other', 'remove', 'redact', 'rename'),
      ...at,
    }),
  },
  {
    weight: 9,
    arbitrary: fc.record({
      do: fc.constant('sync' as const),
      fault: fc.constantFrom(...FAULTS),
      ...at,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constantFrom('copy', 'restore', 'signOut', 'signIn'), ...at }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constantFrom('upgrade', 'rejoin', 'break', 'event', 'takeBack'),
      ...at,
    }),
  },
);

/** The nth of some things, whatever n is. */
const pick = <T>(list: readonly T[], n: number): T | undefined => list[n % list.length];

/** What was typed on a phone, and as whom: a session, and the name it had in the group. */
type Typed = { op: PhoneOp; phone: number; by: OutboxItem['by'] };

/** Three phones, one server, and everything that was typed. */
class World {
  readonly server = new LedgerServer();
  readonly phones: Phone[];
  readonly typed: Typed[] = [];
  /** What was changed at once, which is in no queue. */
  readonly edits: Typed[] = [];
  /** What was taken out of a queue again, by the id of its op, and whether it may have landed. */
  readonly takenBack = new Map<string, boolean>();
  /** How many requests each round took. */
  readonly costs: number[] = [];
  private copy: Copy;
  private n = 0;
  private tags = 0;

  constructor(checksAccount: boolean) {
    this.server.checksAccount = checksAccount;
    // Small pages and little patience, so that every way to catch up is taken.
    Object.assign(this.server.limits, {
      rows: 4,
      boot: 2,
      recent: 3,
      history: 3,
      farBehind: 9,
      since: 1,
      events: 2,
    });
    const names = {
      [seat(1)]: 'Ana',
      [seat(2)]: 'Bruno',
      [seat(3)]: 'Chandra',
      [seat(4)]: 'Dana',
    };
    this.server.addGroup(G, names, {
      [`a:${this.account(1)}`]: seat(1),
      [`a:${this.account(2)}`]: seat(2),
    });
    this.phones = [1, 2, 0].map((person) => new Phone(this.server, this.session(person)));
    this.copy = this.server.copy();
  }

  /** The account of a person. */
  account(person: number): string {
    return uuid('account', person);
  }

  /** A new session of a person, 0 for the guest Chandra. */
  session(person: number): Session {
    this.tags += 1;
    const tag = `tag-of-phone-${String(this.tags).padStart(3, '0')}`;
    if (person !== 0) return { tag, account: this.account(person) };
    if (this.server.groups.has(G)) this.server.enter(G, `d:${tag}`, seat(3));
    return { tag, account: null };
  }

  /** Runs one step. */
  async run(step: Step): Promise<void> {
    const phone = this.phones[step.phone] as Phone;
    if (step.do === 'sync') return this.sync(phone, step.fault, step.a % 6);
    if (step.do === 'copy') this.copy = this.server.copy();
    if (step.do === 'restore') this.server.restore(this.copy);
    if (step.do === 'signOut') phone.session = null;
    if (step.do === 'signIn') {
      phone.session = this.session(step.a % 3);
      phone.signIns += 1;
    }
    if (step.do === 'event') {
      const account = this.account(1 + (step.a % 2));
      this.server.events.set(account, (this.server.events.get(account) ?? 1) + 1 + (step.a % 9));
    }
    // It lasts until the next such step, or to the end of the story.
    if (step.do === 'break') {
      this.server.broken.writes = step.a % 3 === 1;
      this.server.broken.group = step.a % 3 === 2 ? G : null;
    }
    if (step.do === 'upgrade') await this.upgrade(phone, step.a % 3);
    if (step.do === 'rejoin' && phone.session?.account === null) {
      this.server.enter(G, `d:${phone.session.tag}`, seat(3 + (step.a % 2)));
      phone.signIns += 1;
    }
    if (step.do === 'other' || step.do === 'remove' || step.do === 'redact' || step.do === 'rename')
      this.elsewhere(step.do, step.a);
    if (step.do === 'takeBack') await this.takeBack(phone, step.a);
    if (step.do === 'edit') await this.edit(phone, step.a);
    if (step.do === 'bill' || step.do === 'seat' || step.do === 'comment' || step.do === 'group')
      await this.type(phone, step);
  }

  /**
   * Signs somebody in on a guest's phone, which keeps its tag: Ana or Bruno, who have names of their
   * own, or the guest, whose new account keeps the guest's name. The app stores who it is at once.
   */
  private async upgrade(phone: Phone, person: number): Promise<void> {
    const { session } = phone;
    if (session === null || session.account !== null) return;
    const account = this.account(person === 0 ? 100 + this.tags : person);
    const own = this.server.need(G).places.get(`d:${session.tag}`);
    if (person === 0 && own !== undefined) this.server.enter(G, `a:${account}`, own);
    this.tags += 1;
    phone.session = { tag: session.tag, account };
    phone.signIns += 1;
    const { identity } = await phone.memory.meta();
    if (identity?.tag === session.tag)
      await phone.memory.commit({ meta: { identity: { ...phone.session } } });
  }

  /** Changes the first group from a phone that is not in the story. */
  private elsewhere(what: 'other' | 'remove' | 'redact' | 'rename', a: number): void {
    const fold = this.server.fold(G);
    const live = [...fold.entities].filter(([, { deleted }]) => !deleted);
    const [id, head] = pick(live, a) ?? [];
    const seats = [seat(1), seat(2)];
    this.n += 1;
    if (what === 'rename') this.server.rename(G, seat(1 + (a % 3)), `Name ${this.n}`);
    else if (what === 'other' || id === undefined || head === undefined) {
      const e =
        id !== undefined && head?.kind === 'expense' && a % 2 === 0
          ? id
          : uuid('thing', 5_000 + this.n);
      this.server.putBill(G, e, bill(e, seats, 100 + a, `Else ${this.n}`));
    } else if (what === 'remove') this.server.remove(G, id);
    else this.server.redact(G, id, head.kind === 'comment' ? { text: 'removed' } : { d: '' });
  }

  /** Types something new into a phone's queue, on what its screens show. */
  private async type(phone: Phone, { do: what, phone: index, a }: Step): Promise<void> {
    this.n += 1;
    const { n } = this;
    const { memory } = phone;
    const items = await memory.outbox();
    const making = items.filter(({ op }) => op.k === 'group.create').map(({ g }) => g);
    const groups = [...(await memory.groups()).map(({ id }) => id), ...making];
    const g = pick(groups, a);
    let op: PhoneOp;
    if (what === 'group') op = createGroup(n, uuid('group', 100 + n), seat(500 + n));
    else {
      const view = g === undefined ? null : await viewGroup(memory, g);
      if (g === undefined || view === null) return;
      const seats = view.seats.map(({ id }) => id);
      if (what === 'seat') op = addSeat(n, seat(500 + n), { g });
      else if (what === 'bill' && seats.length > 0) {
        const two = [...new Set([pick(seats, a) as string, pick(seats, a * 7 + 1) as string])];
        op = addBill(n, two, { g, tot: 100 + a, d: `Typed ${n}` });
      } else {
        const on = pick(
          view.entities.filter(({ kind }) => kind === 'expense'),
          a,
        );
        if (on === undefined) return;
        op = addComment(n, on.id, `Typed ${n}`, g);
      }
    }
    const { by } = await enqueue(memory, op, phone.clock.now());
    this.typed.push({ op, phone: index, by });
  }

  /** Changes a bill at once, as the edit screen does: on the revision and the epoch it shows. */
  private async edit(phone: Phone, a: number): Promise<void> {
    const view = await viewGroup(phone.memory, G);
    const bills = view?.entities.filter(
      ({ kind, item, deleted }) => kind === 'expense' && !item && !deleted,
    );
    const target = pick(bills ?? [], a);
    if (target === undefined) return;
    this.n += 1;
    const op = {
      ...addBill(this.n, [seat(1), seat(2)], { tot: 200 + a, d: `Edited ${this.n}` }),
      e: target.id,
      b: target.rev,
      s: bill(target.id, [seat(1), seat(2)], 200 + a, `Edited ${this.n}`),
      ...(view?.epoch == null ? {} : { ep: view.epoch }),
    } as PhoneOp;
    // It is made by whoever holds the phone now, whatever the phone still thinks.
    const { session } = phone;
    const mine = session === null ? [] : this.server.memberships(session);
    const by = {
      tag: session?.tag ?? null,
      account: session?.account ?? null,
      seat: mine.find(({ g }) => g === G)?.seat ?? null,
    };
    // Somebody may sign in on a guest's phone while the change is on its way.
    if (a % 4 === 0) {
      phone.script.push(() => null);
      phone.after = (_r, reply) => {
        phone.after = (_r2, later) => later;
        if (session === null || session.account !== null) return reply;
        phone.session = { tag: session.tag, account: this.account(1 + (a % 2)) };
        phone.signIns += 1;
        return { kind: 'offline' };
      };
    }
    this.edits.push({ op, phone: this.phones.indexOf(phone), by });
    await phone.client.sendNow(op);
    phone.after = (_r, reply) => reply;
  }

  /** Takes something out of a phone's queue, with what needs it. */
  private async takeBack({ lock, memory }: Phone, a: number): Promise<void> {
    await lock.run(OUTBOX_LOCK, async () => {
      const before = await memory.outbox();
      const item = pick(before, a);
      if (item === undefined) return;
      const { dropped, mayHaveLanded } = await dropQueued(memory, item.id);
      const after = new Set((await memory.outbox()).map(({ id }) => id));
      const gone = before.filter(({ id }) => !after.has(id));
      expect(gone).toHaveLength(dropped);
      for (const { id } of gone) this.takenBack.set(id, mayHaveLanded.includes(id));
    });
  }

  /** Runs one round in which something may go wrong at a request, or at a commit. */
  private async sync(phone: Phone, fault: Fault, when: number): Promise<void> {
    let count = -1;
    const isNow = (): boolean => count === when;
    let taking: Promise<void> | null = null;
    phone.before = () => {
      count += 1;
      if (!isNow()) return null;
      if (fault === 'takeBack') taking = this.takeBack(phone, when);
      if (fault === 'restore') this.server.restore(this.copy);
      if (fault === 'offline') return { kind: 'offline' };
      return fault === 'error' ? problem(500, 'internal') : null;
    };
    phone.after = (_r, reply) => {
      // The answer is on its way while somebody else changes the group.
      if (isNow() && fault === 'late') this.elsewhere('other', when);
      return isNow() && fault === 'lost' ? { kind: 'offline' } : reply;
    };
    const { odd } = this.server;
    let left = 1 + (when % 3);
    if (fault === 'busy') odd.isBusy = () => left-- > 0;
    if (fault === 'limit') odd.capFrom = () => (left-- > 0 ? when : null);
    if (fault === 'newer') odd.whileLoading = () => this.elsewhere('other', when);
    if (fault === 'silent') odd.isSilent = () => true;
    if (fault === 'kill') phone.commitsLeft = when;
    try {
      await this.round(phone);
    } catch (error) {
      if (!(error instanceof Killed)) throw error;
      phone.start();
    }
    await taking;
    Object.assign(odd, new LedgerServer().odd);
    phone.commitsLeft = null;
    phone.before = () => null;
    phone.after = (_r, reply) => reply;
    phone.clock.advance(2_000);
  }

  /** One round of a phone. It may not say that it is done while there is something it could still do. */
  private async round(phone: Phone): Promise<SyncOutcome> {
    const { memory, requests } = phone;
    const before = requests.length;
    const outcome = await phone.client.sync();
    this.costs.push(requests.length - before);
    if (outcome.status !== 'done') return outcome;
    const items = await memory.outbox();
    const groups = await memory.groups();
    expect(groups.filter(({ loading }) => loading !== null)).toEqual([]);
    for (const item of items)
      if (item.reason === null) expect(isWaitingFor(item, items)).toBe(true);
    expect((await reviewList(memory)).nobodys.count).toBe(0);
    return outcome;
  }

  /** Lets every phone catch up without any trouble. */
  async settle(): Promise<void> {
    Object.assign(this.server.broken, { writes: false, group: null });
    // The limits of the day are over with it.
    for (const phone of this.phones) phone.clock.advance(87_000_000);
    for (let n = 0; n < 4; n += 1) {
      for (const phone of this.phones) {
        phone.clock.advance(3_600_000);
        const outcome = await this.round(phone);
        const { nobodys } = await reviewList(phone.memory);
        const inside = nobodys.count === 0 ? 'done' : 'waiting';
        expect(outcome.status).toBe(phone.session === null ? 'signed_out' : inside);
      }
    }
  }
}

/** What has to be true of a phone once it caught up. */
async function checkPhone(world: World, index: number): Promise<void> {
  const { server } = world;
  const phone = world.phones[index] as Phone;
  const { session, memory } = phone;
  const items = await memory.outbox();
  const groups = await memory.groups();
  if (session === null) {
    expect(groups).toEqual([]);
    expect((await memory.meta()).identity).toBeNull();
  } else {
    // It has the groups of whoever is here now, whole, and no others.
    const { identity, set } = await memory.meta();
    expect(identity).toEqual(session);
    expect(set?.profile.id ?? null).toBe(session.account);
    const mine = server.memberships(session).map(({ g }) => g);
    expect(groups.map(({ id }) => id).sort()).toEqual(mine);
    const seats = new Map(groups.map(({ id, member }) => [id, member.seat]));
    for (const g of mine) {
      expect(await copyOf(phone, g)).toEqual(truthOf(server, g));
      const view = await viewGroup(memory, g);
      expect(view).toMatchObject({ loading: false });
      if (!items.some((item) => item.g === g))
        expect(view?.balances).toEqual(balancesOf(server.fold(g)));
    }
    // All of the queue is in the list, once, and nothing of nobody's is on a screen.
    const { mine: own, nobodys } = await reviewList(memory);
    expect([...own.map(({ id }) => id), ...nobodys.ids].sort()).toEqual(
      items.map(({ id }) => id).sort(),
    );
    for (const { entities, seats: names, item } of await viewGroups(memory))
      for (const shown of [item, ...[...entities, ...names].map((row) => row.item)])
        expect(nobodys.ids).not.toContain(shown);
    // Whatever is left in the queue has a reason, waits for something that has, or is of a guest who
    // is not in the group now.
    for (const item of items)
      if (item.reason === null && !isWaitingFor(item, items))
        expect(ownerOf(item, session, seats)).toBe('unknown');
  }

  // Everything typed landed, is still in the queue, or was given up as somebody else's.
  const queue = new Set(items.map(({ id }) => id));
  for (const { op, phone: on } of world.typed) {
    // What was taken back is gone, unless whoever took it was told that it may have landed.
    const isSent = world.takenBack.get(op.id);
    if (isSent === false) expect(server.landed.has(op.id)).toBe(false);
    if (isSent !== undefined) continue;
    if (on !== index || server.landed.has(op.id) || queue.has(op.id)) continue;
    const drop = phone.dropped.find(({ item }) => item.id === op.id);
    expect(drop && drop.me && ownerOf(drop.item, drop.me, drop.seats)).toBe('other');
  }
}

describe('phones that go through anything', () => {
  it('end with what the server has, and lose nothing on the way', async () => {
    // Most phones are in use when the story starts; the others have never synced.
    const story = fc.record({
      inUse: fc.array(fc.nat(3), { minLength: 3, maxLength: 3 }),
      steps: fc.array(stepArb, { minLength: 10, maxLength: 60 }),
      // Phone and server each see to it that nothing goes out as somebody else's; the phone has to
      // manage alone too.
      checksAccount: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(story, async ({ inUse, steps, checksAccount }) => {
        const world = new World(checksAccount);
        for (const [index, phone] of world.phones.entries())
          if (inUse[index] !== 0) await phone.client.sync();
        for (const step of steps) await world.run(step);
        await world.settle();
        for (const index of world.phones.keys()) await checkPhone(world, index);
        // Nor did a phone go round in circles.
        const total = world.costs.reduce((sum, n) => sum + n, 0);
        expect(Math.max(...world.costs)).toBeLessThanOrEqual(20);
        expect(total).toBeLessThanOrEqual(world.costs.length * 5 + 20);

        for (const [g, { ops }] of world.server.groups) {
          // Nothing landed twice.
          expect(new Set(ops.map(({ op_id }) => op_id)).size).toBe(ops.length);
          const texts = [...world.server.fold(g).entities.values()]
            .map(({ state }) => JSON.stringify(state).match(/Typed \d+/)?.[0])
            .filter((text) => text !== undefined);
          expect(new Set(texts).size).toBe(texts.length);
        }
        // Nothing landed in the name of somebody else.
        for (const { op, by } of [...world.typed, ...world.edits]) {
          const lander = world.server.landed.get(op.id);
          if (lander === undefined || by.tag === null) continue;
          if (by.account !== null) expect(lander.account).toBe(by.account);
          else {
            // A guest may have an account by now, but still has the name, and never started a group.
            expect(lander.seat).toBe(by.seat);
            expect(op.k).not.toBe('group.create');
          }
        }
      }),
      { numRuns: inject('fcRuns'), seed: inject('fcSeed') },
    );
  }, 600_000);
});
