import { HOT_STATEMENTS } from '@pitchkin/db';
import type { PhoneOp } from '@pitchkin/engine';
import {
  Broken,
  checkInvariants,
  checkQuiescent,
  comeToRest,
  doStep,
  makeWorld,
  opening,
  type SimRequest,
  type SimResponse,
  type Step,
  type Story,
  type World,
} from '@pitchkin/testkit/sync-sim';
import fc from 'fast-check';
import { describe, expect, inject, it } from 'vitest';
import { reviewList } from '../../../web/src/lib/sync/outbox';
import type { OutboxItem } from '../../../web/src/lib/sync/types';
import { DAILY } from '../../src/limits';
import type { Db } from '../../src/ports/db';
import { hear, PER_STORY, SEEDS, share, stories, tellAll, WIDE } from './hear';
import { SimServer, type ServerOptions } from './server';

const fresh = inject('simSeed');

/** Steps of a story, each as its command, its phone and the two numbers that choose the rest. */
const steps = (...list: [name: string, p?: number, a?: number, b?: number][]): Step[] =>
  list.map(([name, p = 0, a = 0, b = 0]) => ({ do: name, p, a, b }));

/** Rounds of a phone, enough for it to be used to what is wrong. */
const rounds = (p: number, n = 6): Step[] =>
  Array.from({ length: n }, () => steps(['sync', p])).flat();

/** What a phone does while something about it stays wrong, and what the others do meanwhile. */
const whileBroken = (kind: number): Story => [
  ...steps(['group', 2], ['sync', 2], ['bill', 2, 1], ['bill', 2, 2], ['break', 2, kind]),
  ...rounds(2),
  ...steps(['bill', 0, 1, 1], ['person', 0], ['sync'], ['edit', 0, 0, 0], ['bill', 2, 3]),
  ...rounds(2),
  ...steps(['mend'], ['sync', 2], ['sync', 2]),
];

/** Stories that are always told: what random ones rarely come to, and each that once found a fault. */
const STORIES: Record<string, [phones: number, story: Story]> = {
  'a phone whose writes never arrive': [3, whileBroken(0)],
  'a phone for which one group always fails': [3, whileBroken(1)],
  'a phone that gets an answer it cannot read': [3, whileBroken(2)],
  'a phone whose balances never agree': [3, whileBroken(3)],
  'a new name whose answer was lost, and then somebody claims that person': [
    3,
    steps(['rename', 0, 950, 538], ['claim', 2, 9, 715], ['resend', 0, 0, 1]),
  ],
  'a bill that somebody else changed since, sent again once its group is deleted': [
    3,
    steps(['sync', 1], ['edit', 1], ['resend', 1, 0, 3], ['groupDelete'], ['resend', 1, 0, 1]),
  ],
  'a group that was erased comes back with an older ledger, while a phone still has it': [
    3,
    [
      ...steps(['sync', 0], ['sync', 1], ['sync', 2], ['groupDelete', 2], ['purge', 0, 0, 3]),
      ...steps(['travel'], ['person', 1], ['person', 1, 1], ['sync', 1], ['sync', 2]),
    ],
  ],
  'a bill that lands while its phone loses the answer, and then the group': [
    3,
    steps(['bill'], ['stop', 0, 1], ['unclaim']),
  ],
  'a change of the link after a restore took back the last join of its phone': [
    3,
    steps(['join', 1, 0, 2], ['travel'], ['linkOff', 1]),
  ],
  'a first join as a new name whose answer is lost, and which is sent again': [
    3,
    steps(['signOut'], ['joinTwice'], ['sync'], ['bill'], ['sync']),
  ],
  'a bill that goes out with the question what became of another group': [
    6,
    [
      ...steps(['bill', 2], ['sync', 2], ['travel'], ['edit', 3], ['claim', 0, 1], ['bill', 3]),
      ...steps(['sync', 3]),
    ],
  ],
  'a group that is typed while somebody signs in on the same phone': [
    11,
    [
      {
        do: 'together',
        steps: steps(['rename', 6, 841, 709], ['sync', 10], ['signIn', 5, 740, 592], ['group', 5]),
        order: [2, 0, 2, 3, 2, 3, 2],
      },
    ],
  ],
  'a person who is typed while the phone joins under another name': [
    3,
    [
      {
        do: 'together',
        steps: steps(['join', 1, 0, 2], ['person', 1, 4], ['bill', 1, 4]),
        order: [3, 2, 2, 1, 1, 2, 3, 1, 0, 2, 2, 1, 0, 0, 1, 2, 2, 0, 3, 1, 2, 3, 0, 3],
      },
      ...steps(['sync', 1]),
    ],
  ],
  'a phone that goes to somebody else while it cannot load the group they share': [
    3,
    steps(['break', 0, 1], ['claim', 1, 0, 1], ['sync'], ['handOver']),
  ],
  'a bill that is typed while its phone hears that it is signed out, and then somebody else': [
    3,
    [
      ...steps(['claim', 1, 0, 1], ['expire']),
      { do: 'together', steps: steps(['sync'], ['bill']), order: [0, 1, 1, 0, 0, 0, 0, 0, 0] },
      ...steps(['signIn', 0, 4, 1], ['sync'], ['sync']),
    ],
  ],
  'a bill that is typed while its phone hears that it left the group, and then another name': [
    3,
    [
      ...steps(['removeSeat', 0, 2]),
      {
        do: 'together',
        steps: steps(['sync', 1], ['bill', 1]),
        order: [0, 1, 1, 0, 0, 0, 0, 0, 0],
      },
      ...steps(['join', 1, 0, 1], ['sync', 1], ['sync', 1]),
    ],
  ],
  'a bill of a guest that lands while the app is stopped, and then the session is over': [
    3,
    steps(['bill', 1], ['stop', 1, 44], ['expire', 1]),
  ],
  'a comment on a bill that waits for a person who was refused': [
    3,
    [
      ...steps(['offline'], ['reprieve', 1, 402, 628]),
      {
        do: 'together',
        steps: steps(['comment', 2, 394, 784], ['person', 0, 721, 781], ['undo', 1, 319, 469]),
        order: [2, 0, 1, 1, 3, 1, 3, 3, 3, 1, 1, 3, 1],
      },
      ...steps(['sync', 1, 607, 801]),
      {
        do: 'together',
        steps: steps(['linkReset', 2, 309, 635], ['bill', 0, 309, 635], ['purge', 1, 309, 635]),
        order: [
          ...[1, 2, 2, 1, 0, 2, 0, 0, 3, 0, 3, 2, 0, 1, 0],
          ...[0, 1, 1, 3, 3, 3, 0, 2, 1, 2, 3, 0, 0, 3, 0],
        ],
      },
      {
        do: 'together',
        steps: [
          ...steps(['signIn', 0, 938, 694], ['handOver', 0, 938, 694]),
          ...steps(['bill', 0, 938, 694], ['lose', 2, 938, 694]),
        ],
        order: [0, 3, 2, 3, 3, 0, 1, 1],
      },
      ...steps(['comment', 0, 798, 182]),
    ],
  ],
  'a bill typed under one name on a phone whose next name is removed': [
    6,
    [
      ...steps(['retry', 0, 7], ['rename', 9, 0, 4], ['purge', 9, 308, 346]),
      ...steps(['linkChange', 2, 807, 650], ['undo', 5, 196, 546], ['bill', 5, 917, 474]),
      ...steps(['joinNew', 4, 913, 785]),
      {
        do: 'together',
        steps: [
          ...steps(['linkReset', 10, 824, 959], ['uncomment', 8, 824, 959]),
          ...steps(['late', 6, 824, 959], ['joinNew', 11, 824, 959]),
        ],
        order: [2, 1, 0, 1, 3, 0, 3, 1, 0, 1, 1, 0, 1, 0, 2],
      },
      ...steps(['removeSeat', 8, 830, 310]),
    ],
  ],
  // The join is over before the removal begins, and between them nobody looks.
  'a bill on a phone that joins as a name which is removed at the same moment': [
    4,
    [
      ...steps(['bill', 3]),
      {
        do: 'together',
        steps: steps(['join', 3, 0, 1], ['removeSeat', 0, 1]),
        order: [0, ...Array<number>(40).fill(1)],
      },
    ],
  ],
  'two names of a group that are claimed for one account at the same moment': [
    5,
    [
      {
        do: 'together',
        steps: steps(['claim', 2, 210, 904], ['claim', 8, 163, 329], ['uncomment', 4, 852, 768]),
        order: [1, 2],
      },
    ],
  ],
  'a group that somebody uses twice at the moment in which it is put away as unused': [
    12,
    [
      {
        do: 'together',
        steps: [
          ...steps(['signUp', 3, 850, 343], ['dormant', 9, 850, 343]),
          ...steps(['unclaim', 4, 850, 343], ['lose', 7, 850, 343]),
        ],
        order: [3, 1, 3, 1, 0, 1],
      },
      {
        do: 'together',
        steps: [
          ...steps(['history', 5, 994, 548], ['dormant', 11, 296, 907]),
          ...steps(['linkReset', 7, 685, 718], ['bill', 8, 40, 419]),
        ],
        order: [0, 3, 3, 3, 2, 3, 3, 2, 1, 3, 0, 3],
      },
    ],
  ],
  'a new group that is taken back in one tab while a bill for it is typed in another': [
    3,
    [
      { do: 'group', p: 5, a: 9, b: 0 },
      {
        do: 'together',
        steps: steps(['takeBack', 11, 815, 730], ['bill', 2, 815, 730]),
        order: [],
      },
    ],
  ],
  'a bill for a name that an older ledger did not have, before the name is sent again': [
    7,
    [
      ...steps(['claim', 9, 5, 728], ['rename', 8, 3, 0], ['person', 6]),
      {
        do: 'together',
        steps: steps(['edit', 1, 829, 463], ['stop', 6, 829, 463]),
        order: [3, 3, 3, 0, 0, 2, 1, 0, 2, 2, 1, 0],
      },
      ...steps(['travel', 0, 652, 456], ['shares', 1, 998, 788]),
    ],
  ],
  'a comment on a bill that an older ledger did not have, before the bill is sent again': [
    7,
    [
      ...steps(['claim', 9, 5, 728], ['rename', 8, 3, 0], ['bill', 6]),
      {
        do: 'together',
        steps: steps(['edit', 1, 829, 463], ['stop', 6, 829, 463]),
        order: [3, 3, 3, 0, 0, 2, 1, 0, 2, 2, 1, 0],
      },
      ...steps(['travel', 0, 652, 456], ['comment', 1, 0, 2]),
    ],
  ],
  'a bill that lands under a new name nobody heard of, just before the phone joins once more': [
    5,
    [
      { do: 'unheard', p: 9, a: 2, b: 0 },
      {
        do: 'together',
        steps: steps(['unheard', 4, 3, 618], ['lose', 4, 3, 618], ['takeBack', 7, 3, 618]),
        order: [2, 1],
      },
    ],
  ],
  'a group that comes back after the only round of a step, by a phone whose clock is behind': [
    4,
    steps(['skew', 6, 821], ['retry', 1, 0, 7]),
  ],
  // The first number means a sign-out and then a join, the second that the answer is lost after its cookie.
  'an account that signs out and a guest who joins on its phone, and neither answer is heard': [
    3,
    steps(['unheard', 0, 9, 1], ['unheard', 0, 1, 1], ['sync']),
  ],
  'an app that makes a bill anew which it still shows, but which an older ledger never had': [
    10,
    steps(['retry', 11, 7], ['travel', 2], ['faulty', 11, 0, 9]),
  ],
  'a guest whom an older ledger gives an earlier name back': [
    6,
    steps(['join', 3], ['bill', 3], ['travel', 2], ['sync', 3]),
  ],
  'a doubt about one group that a page of another one does not settle': [
    6,
    [
      ...steps(['travel', 6, 5, 9], ['claim', 10, 7, 6], ['unheard', 9, 992, 958]),
      ...steps(['edit', 3, 138, 945], ['join', 9, 343, 107]),
    ],
  ],
  'two copies of the ledger with as many changes, and not the same ones': [
    3,
    [
      ...steps(['settings', 0, 0, 1], ['backup', 0, 0, 1], ['travel', 0, 1, 0], ['sync', 0]),
      ...steps(['settings', 0, 0, 3], ['sync', 0], ['travel', 0, 0, 1]),
    ],
  ],
  'a group whose time ran out, and whose turn comes when another one is due': [
    4,
    [
      ...steps(['reprieve', 0, 369], ['groupDelete', 2]),
      { do: 'together', steps: steps(['purge', 1, 291]), order: [] },
      ...steps(['purge', 2, 4, 382]),
    ],
  ],
};

describe('phones against the real server', () => {
  it.each(Object.entries(STORIES))('%s', { timeout: 60_000 }, async (_name, [count, story]) => {
    await hear(story, count);
  });

  it('a guest who types a group and signs in before the next round', async () => {
    await hear(steps(['group', 1], ['signIn', 1, 1]), 3);
  });

  // A join on a phone whose session is over makes a new device, and what is typed next is that one's.
  it.each([
    ['signs in', 'signIn'],
    ['signs up', 'signUp'],
  ])('a guest who joins anew, types and %s before the next round', async (_what, enter) => {
    const story = steps(['revoke', 1], ['join', 1, 0, 1], ['bill', 1], [enter, 1, 1]);
    const w = await hear(story, 3);
    const typed = [...w.typed].filter(([, { phone }]) => phone === 'p1');
    expect(typed.map(([id, { op, login }]) => [op.k, login, w.landed.has(id)])).toEqual([
      ['expense.put', null, true],
    ]);
  });

  // The numbers mean a join as a name that is free, and then a bill.
  it.each([
    ['the answer is lost', 0, false],
    ['the answer breaks off after the cookie', 1, false],
    ['the request is lost', 2, true],
    ['the app is stopped before it stored the answer', 3, false],
  ])('a guest who joins as somebody else, where %s', async (_what, how, isSent) => {
    const w = await hear(steps(['unheard', 1, 0, 8 + how], ['sync', 1]), 3);
    const [bill] = [...w.typed.values()].filter(({ op, phone }) => {
      return phone === 'p1' && op.k === 'expense.put';
    });
    const { mine, nobodys } = await reviewList(w.phone(1).memory);
    // The person who typed it sees it in the group, or that something is there that nobody claims.
    expect(w.landed.has(bill?.op.id ?? '')).toBe(isSent);
    expect([mine, nobodys.ids]).toEqual([[], isSent ? [] : [bill?.op.id]]);
  });

  // The guest knows nothing of the deletion when they type, and nothing of the way back when they sync.
  it('a bill refused because its group was deleted, which is sent again once the group is back', async () => {
    const deleted = steps(['groupDelete'], ['bill', 1], ['sync', 1]);
    const refused = await hear([...deleted], 3);
    const [item] = await refused.phone(1).memory.outbox();
    expect(item?.reason).toBe('group_deleted');
    const w = await hear([...deleted, ...steps(['groupRestore'], ['sync', 1], ['retry', 1])], 3);
    expect(w.tally.get('retry')).toBe(1);
    expect(await w.phone(1).memory.outbox()).toEqual([]);
    const typed = [...w.typed.values()].filter(({ phone }) => phone === 'p1');
    expect(typed.map(({ op }) => [op.k, w.landed.has(op.id)])).toEqual([['expense.put', true]]);
  });

  // The group left because of the second name, and the first one is still theirs to come back as.
  it('a bill typed under one name, whose phone comes back as that one after its next was removed', async () => {
    const out = steps(['bill', 5, 1], ['joinNew', 5], ['removeSeat', 0, 3], ['sync', 5]);
    const w = await hear(out, 6);
    const [item] = await w.phone(5).memory.outbox();
    const [g, name] = [item?.g ?? '', item?.by.seat ?? ''];
    expect([item?.reason, w.typed.get(item?.id ?? '')?.seat]).toEqual(['removed', name]);
    const group = w.ledger.groups.find(({ id }) => id === g);
    const place = { group: g, secret: group?.link_secret ?? '', seat: name };
    expect(await w.phone(5).join(place)).toMatchObject({ kind: 'ok' });
    await checkInvariants(w);
    await comeToRest(w);
    await checkQuiescent(w);
    expect(await w.phone(5).memory.outbox()).toEqual([]);
    expect(w.landed.has(item?.id ?? '')).toBe(true);
  });

  /** Plays steps in a world, with the checks after each of them. */
  const go = async (w: World, story: Story): Promise<void> => {
    for (const step of story) {
      await doStep(w, step);
      await checkInvariants(w);
    }
  };
  /** A phone of a guest who typed a bill, and who is out of its group since the link was reset. */
  async function isOut(w: World, change?: (answer: SimResponse) => SimResponse): Promise<string> {
    await go(w, steps(['bill', 5]));
    const g = (await w.phone(5).memory.outbox())[0]?.g ?? '';
    const at = w.ledger.groups.findIndex(({ id }) => id === g);
    await go(w, steps(['linkReset', 0, at]));
    if (change !== undefined) w.net.fault('p5', { after: (_r, answer) => change(answer) });
    await go(w, steps(['sync', 5]));
    return g;
  }
  /** Joins a group on that phone by the link that it has now. */
  async function joins(
    w: World,
    g: string,
    as: { seat: string } | { newSeat: { id: string; name: string } },
  ): Promise<void> {
    const secret = w.ledger.groups.find(({ id }) => id === g)?.link_secret ?? '';
    expect(await w.phone(5).join({ group: g, secret, ...as })).toMatchObject({ kind: 'ok' });
    await checkInvariants(w);
  }

  it('a guest who types a bill, is signed out by a new link, and comes back as somebody else', async () => {
    const w = await hear([], 6);
    const g = await isOut(w);
    const [item] = await w.phone(5).memory.outbox();
    expect(item?.reason).toBe('link_reset');
    await joins(w, g, { newSeat: { id: w.newSeat(), name: w.text(g, 'Joined') } });
    await comeToRest(w);
    await checkQuiescent(w);
    expect(await w.phone(5).memory.outbox()).toEqual([]);
    expect(w.landed.has(item?.id ?? '')).toBe(false);
  });

  // One of the names of the phone was removed, but not the one it had last.
  it.each(['removed', 'purged', 'claimed'])(
    'a server that says "%s" to a phone after a new link',
    async (why) => {
      const w = await hear(
        steps(['bill', 5], ['joinNew', 5], ['removeSeat', 0, 3], ['sync', 5]),
        6,
      );
      const [item] = await w.phone(5).memory.outbox();
      expect(item?.reason).toBe('removed');
      await joins(w, item?.g ?? '', { seat: item?.by.seat ?? '' });
      await go(w, steps(['sync', 5]));
      expect(await w.phone(5).memory.outbox()).toEqual([]);

      await isOut(w, (answer) => ({
        ...answer,
        text: answer.text.replace('"why":"link_reset"', `"why":"${why}"`),
      }));
      expect((await w.phone(5).memory.outbox()).map(({ reason }) => reason)).toEqual([why]);
      await comeToRest(w);
      await expect(checkQuiescent(w)).rejects.toThrow('what was refused was refused rightly');
    },
  );

  // Only a start that was taken back, and that did not land after all, leaves a bill without a group.
  it.each([
    ['its start still waits', 1],
    ['its start was on its way when it was taken back, and landed', 2],
    ['the start that was taken back is that of another group', 2],
  ])('a phone that takes a group for unknown though %s', async (why, p) => {
    const w = await hear([], 3);
    const phone = w.phone(p);
    // The start of a guest is refused, and stays.
    await go(w, steps(['group', p, 9]));
    const start = (await phone.memory.outbox()).find(({ op }) => op.k === 'group.create');
    expect(start).toBeDefined();
    await comeToRest(w);
    await checkQuiescent(w);
    expect(w.landed.has(start?.id ?? '')).toBe(p === 2);
    if (p === 2) w.letGo.add(start?.id ?? '');

    const g = why.includes('another') ? w.newId() : (start?.g ?? '');
    const head = { id: w.newId(), g, at: 0, e: w.newId(), b: 0 };
    await w.type(phone, { ...head, k: 'expense.put', s: {} } as PhoneOp, null);
    const item = (await phone.memory.outbox()).find(({ id }) => id === head.id) as OutboxItem;
    await phone.memory.commit({ outboxPut: [{ ...item, reason: 'not_found' }] });
    await expect(checkQuiescent(w)).rejects.toThrow('what was refused was refused rightly');
  });

  it('a phone that holds something else than the server after its round', async () => {
    const w = await hear([], 3);
    const phone = w.phone(1);
    await doStep(w, { do: 'sync', p: 1, a: 0, b: 0 });
    const [local] = await phone.memory.groups();
    if (local === undefined || local.group === null) throw new Error('no group');
    const group = { ...local, group: { ...local.group, name: 'Else' } };
    await phone.memory.commit({ groups: [group] });
    const rule = 'a phone that is up to date holds what the server holds';
    await expect(checkInvariants(w)).rejects.toThrow(rule);
  });

  // The phone joined twice, and then another one did.
  it.each([
    ['a name that its phone had before', 3],
    ['the name of a phone that joined later', 1],
  ])('a bill that lands under %s', async (_, back) => {
    const w = await hear(steps(['joinNew', 4], ['joinNew', 4], ['joinNew', 3]), 5);
    await go(w, steps(['bill', 4]));
    const [item] = await w.phone(4).memory.outbox();
    const names = (w.books.get(item?.g ?? '')?.ops ?? [])
      .filter(({ kind }) => kind === 'device.join')
      .map(({ actor_seat_id }) => actor_seat_id);
    expect(new Set(names.slice(-3)).size).toBe(3);
    await doStep(w, { do: 'sync', p: 4, a: 0, b: 0 });
    const { changes } = await w.server.ledger.run(
      'UPDATE ops SET actor_seat_id = ?1 WHERE op_id = ?2',
      names.at(-back) ?? null,
      item?.id ?? '',
    );
    expect(changes).toBe(1);
    await expect(checkInvariants(w)).rejects.toThrow('in the name of who typed it');
  });

  // What the older ledger holds, or what was only changed since, was there all the time.
  it.each(['seat_unknown', 'target_missing'] as const)(
    'a phone that is told "%s" of what an older ledger had',
    async (reason) => {
      const name = reason === 'seat_unknown' ? 'bill' : 'comment';
      const w = await hear(steps(['bill', 1], ['sync', 1], ['backup'], ['travel']), 3);
      const phone = w.phone(1);
      await go(w, steps(['rename', 1], ['edit', 1], [name, 1]));
      const item = (await phone.memory.outbox()).at(-1) as OutboxItem;
      expect(item.op.k).toBe(name === 'bill' ? 'expense.put' : 'comment.add');
      await phone.memory.commit({ outboxPut: [{ ...item, reason }] });
      await comeToRest(w);
      await expect(checkQuiescent(w)).rejects.toThrow('what was refused was refused rightly');
    },
  );

  // It never hears that it was in the group again, so it asks nothing of it and keeps the older reason.
  it('a phone that is told of a removed name, and is in and out again without hearing of it', async () => {
    const w = await hear(steps(['bill', 5], ['joinNew', 5], ['removeSeat', 0, 3], ['sync', 5]), 6);
    const [item] = await w.phone(5).memory.outbox();
    const g = item?.g ?? '';
    const secret = w.ledger.groups.find(({ id }) => id === g)?.link_secret ?? '';
    w.net.loseNext('p5');
    await w.phone(5).join({ group: g, secret, seat: item?.by.seat ?? '' });
    w.since.hasMishap = true;
    await checkInvariants(w);
    expect(w.places.get('p5')).toContain(g);
    const at = w.ledger.groups.findIndex(({ id }) => id === g);
    await go(w, steps(['linkReset', 0, at]));
    await comeToRest(w);
    await checkQuiescent(w);
    expect((await w.phone(5).memory.outbox()).map(({ reason }) => reason)).toEqual(['removed']);
  });

  // They are slow on purpose, so that the second one is under way before the first one ends.
  it('two requests that are still under way when everybody comes to rest', async () => {
    const arrives = async ({ ray }: SimRequest): Promise<void> => {
      if (ray.endsWith('-late')) await new Promise((done) => setTimeout(done, 500));
    };
    const story = steps(['bill', 1], ['bill', 3], ['late', 1, 1], ['late', 3, 1]);
    const w = await hear(story, 4, { ...WIDE, arrives });
    expect([...w.typed.keys()].filter((id) => !w.landed.has(id))).toEqual([]);
  });

  it(`new stories, of seed ${fresh}`, { timeout: 600_000 + share * PER_STORY }, () =>
    tellAll(fresh, share),
  );
});

/** A server whose batches have some statements changed. */
const spoiled = (changes: Record<string, string>): ServerOptions => ({
  db: (inner: Db): Db => ({
    ...inner,
    batch: (stmts) =>
      inner.batch(stmts.map(({ sql, params }) => ({ sql: changes[sql] ?? sql, params }))),
  }),
});

/** The guard of a group without its head: it refuses only what is being erased. */
const ERASED_ALONE = `INSERT INTO batch_guard (ok)
SELECT 0 FROM json_each(?1) AS c JOIN groups g ON g.id = c.value->>'g'
WHERE g.purging_at IS NOT NULL`;

const { guardHeads, insertOps, dropGrants } = HOT_STATEMENTS;

describe('a fault that is put there on purpose', () => {
  const faults: [string, ServerOptions][] = [
    // The key of the log refuses most of what this guard is for, but not a write to a group that the
    // job began to erase meanwhile.
    ['nothing checks that a group is as it was read', spoiled({ [guardHeads]: 'SELECT ?1' })],
    [
      'an op takes the place of another one',
      spoiled({
        [guardHeads]: ERASED_ALONE,
        [insertOps]: insertOps.replace('INSERT INTO', 'INSERT OR REPLACE INTO'),
      }),
    ],
    [
      'the end of a group takes the places of phones in others',
      spoiled({ [dropGrants]: 'DELETE FROM guest_grants WHERE ?1 IS NOT NULL AND ?2 > 0' }),
    ],
  ];

  it.for(faults)('is found when %s', { timeout: 300_000 }, async ([, fault], { annotate }) => {
    const options = { ...WIDE, ...fault };
    const found = await fc.check(stories(options, 6), {
      seed: SEEDS[0] ?? 1,
      numRuns: 100,
      endOnFailure: true,
    });
    expect(found.errorInstance).toBeInstanceOf(Broken);
    // How many stories it took, and what gave it away.
    await annotate(`${found.numRuns}: ${(found.errorInstance as Broken).rule}`);
  });
});

describe('the limits of a day', () => {
  it('stop a phone for the day and lose nothing', { timeout: 120_000 }, async () => {
    const w = await makeWorld((stage) => new SimServer(stage), { phones: 3 });
    for (const step of opening(3)) {
      await doStep(w, step);
      await checkInvariants(w);
    }
    // A guest types more than a guest may send in a day.
    for (let n = 0; n < 320; n += 1) await doStep(w, { do: 'bill', p: 1, a: n, b: 0 });
    await checkInvariants(w);
    for (const step of rounds(1, 12)) {
      await doStep(w, step);
      await checkInvariants(w);
    }
    const guest = w.phone(1);
    expect((await guest.memory.outbox()).length).toBe(320 - DAILY.guestOps);
    // The day turns, and what waited lands.
    await comeToRest(w);
    await checkQuiescent(w);
    expect(await guest.memory.outbox()).toEqual([]);
    expect([...w.typed.keys()].filter((id) => !w.landed.has(id))).toEqual([]);
  });
});
