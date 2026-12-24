import { HOT_STATEMENTS } from '@pitchkin/db';
import {
  Broken,
  checkInvariants,
  checkQuiescent,
  comeToRest,
  COMMANDS,
  doStep,
  makeWorld,
  opening,
  shorten,
  storyArb,
  tell,
  type Stage,
  type Step,
  type Story,
  type World,
} from '@pitchkin/testkit/sync-sim';
import fc from 'fast-check';
import { describe, expect, inject, it } from 'vitest';
import { DAILY } from '../../src/limits';
import type { Db } from '../../src/ports/db';
import { SimServer, type ServerOptions } from './server';

/** The most steps of a story after its opening. */
const MOST_STEPS = 40;
/** The seeds that every run tells stories from. The last share of the stories is new each time. */
const SEEDS = [1, 2, 3, 4];
/** A server on which no story runs into the limits of a day. */
const WIDE: ServerOptions = { capScale: 1_000 };
/** The time a story gets on a slow machine, and how often a story that failed is told again to shorten it. */
const [PER_STORY, MOST_TRIES] = [5_000, 400];

const [runs, phones, fresh] = [inject('simRuns'), inject('simPhones'), inject('simSeed')];
const share = Math.ceil(runs / (SEEDS.length + 1));

/** How often each command did something in the stories of the fixed seeds. */
const tally = new Map<string, number>();
const peak = { queries: 0, requests: 0 };

/** Tells a story and counts what happened in it. */
async function hear(story: Story, count: number, options = WIDE): Promise<World> {
  const w = await tell((stage) => new SimServer(stage, options), { phones: count }, story);
  for (const [name, n] of w.tally) tally.set(name, (tally.get(name) ?? 0) + n);
  peak.queries = Math.max(peak.queries, w.peak.queries);
  peak.requests = Math.max(peak.requests, w.peak.requests);
  return w;
}

/** Any story, with any number of phones. */
const stories = (options = WIDE, most = phones): fc.IAsyncProperty<[Story, number]> =>
  fc.asyncProperty(
    storyArb(MOST_STEPS),
    fc.integer({ min: 3, max: most }),
    async (story, count) => {
      await hear(story, count, options);
    },
  );

/** The rule that a story breaks, or null; what is no broken rule is named as it is. */
async function ruleOf(story: Story, count: number): Promise<string | null> {
  try {
    await hear(story, count);
    return null;
  } catch (error) {
    return error instanceof Broken ? error.rule : String(error);
  }
}

/** Tells the stories of a seed. One that fails is made shorter and printed, ready to be told again. */
async function tellAll(seed: number, numRuns: number): Promise<void> {
  const { counterexample, errorInstance, counterexamplePath } = await fc.check(stories(), {
    seed,
    numRuns,
    endOnFailure: true,
  });
  if (counterexample === null) return;
  const [story, count] = counterexample;
  const rule = await ruleOf(story, count);
  const isStillWrong = async (next: Story): Promise<boolean> =>
    rule !== null && (await ruleOf(next, count)) === rule;
  const shortest = await shorten(story, isStillWrong, MOST_TRIES);
  const again = `SIM_SEED=${seed} SIM_PHONES=${phones}, story ${counterexamplePath ?? ''}`;
  const { message } = errorInstance as Error;
  throw new Error(`${message}\n${again}\n[${count}, ${JSON.stringify(shortest)}]`, {
    cause: errorInstance,
  });
}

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
};

describe('phones against the real server', () => {
  it.each(Object.entries(STORIES))('%s', { timeout: 60_000 }, async (_name, [count, story]) => {
    await hear(story, count);
  });

  // The known gaps. Each fails until it is closed, and then its name can go from the list of them.
  it.fails('a guest who joins anew, types and signs in before the next round', async () => {
    const story = steps(['revoke', 1], ['join', 1], ['bill', 1], ['signIn', 1, 1]);
    const server = (stage: Stage): SimServer => new SimServer(stage, WIDE);
    await tell(server, { phones: 3, gaps: ['join'] }, story);
  });

  it.fails('a guest who types a group and signs in before the next round', async () => {
    const story = steps(['group', 1], ['signIn', 1, 1]);
    const server = (stage: Stage): SimServer => new SimServer(stage, WIDE);
    await tell(server, { phones: 3, gaps: ['nobodys'] }, story);
  });

  it.each(SEEDS)('the stories of seed %i', { timeout: 600_000 + share * PER_STORY }, (seed) =>
    tellAll(seed, share),
  );

  it('has every command do something in them', { skip: runs < 100 }, async ({ annotate }) => {
    await annotate(JSON.stringify({ ...peak, ...Object.fromEntries(tally) }));
    expect(Object.keys(COMMANDS).filter((name) => !tally.has(name))).toEqual([]);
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
