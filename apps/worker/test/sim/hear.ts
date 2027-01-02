import {
  Broken,
  shorten,
  storyArb,
  tell,
  type Story,
  type World,
} from '@pitchkin/testkit/sync-sim';
import fc from 'fast-check';
import { inject } from 'vitest';
import { SimServer, type ServerOptions } from './server';

/** The most steps of a story after its opening. */
const MOST_STEPS = 40;
/** The seeds that every run tells stories from. The last share of the stories is new each time. */
export const SEEDS = [1, 2, 3, 4];
/** A server on which no story runs into the limits of a day. */
export const WIDE: ServerOptions = { capScale: 1_000 };
/** The same with short pages, so that a few dozen ops take several of them, and old ones are not at hand. */
const SHORT: ServerOptions = {
  ...WIDE,
  limits: { pageRows: 12, bootstrapRows: 15, recentOps: 10, historyRows: 8, farBehind: 60 },
};
/** The time a story gets on a slow machine, and how often a story that failed is told again to shorten it. */
export const [PER_STORY, MOST_TRIES] = [5_000, 400];

const [runs, phones] = [inject('simRuns'), inject('simPhones')];
/** How many stories each seed tells. */
export const share = Math.ceil(runs / (SEEDS.length + 1));

/** How often each command did something in the stories of a file, and the most it took. */
export const tally = new Map<string, number>();
export const peak = { queries: 0, requests: 0 };

/** Tells a story and counts what happened in it. With an even number of phones the pages are short. */
export async function hear(story: Story, count: number, given?: ServerOptions): Promise<World> {
  const options = given ?? (count % 2 === 0 ? SHORT : WIDE);
  const w = await tell((stage) => new SimServer(stage, options), { phones: count }, story);
  for (const [name, n] of w.tally) tally.set(name, (tally.get(name) ?? 0) + n);
  peak.queries = Math.max(peak.queries, w.peak.queries);
  peak.requests = Math.max(peak.requests, w.peak.requests);
  return w;
}

/** Any story, with any number of phones. */
export const stories = (
  options?: ServerOptions,
  most = phones,
): fc.IAsyncProperty<[Story, number]> =>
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

/**
 * The command that tells a story again, by its seed, the most phones of its run and its place among the
 * stories of the seed. A seed has the same stories in every run, so it needs only the ones before it.
 */
export function replayOf(seed: number, most: number, path: string | null): string {
  const least = (Number.parseInt(path ?? '0', 10) + 1) * (SEEDS.length + 1);
  return `SIM_SEED=${seed} SIM_PHONES=${most} SIM_RUNS=${least} npm run test:worker -- apps/worker/test/sim/stories.test.ts -t "new stories"`;
}

/** Tells the stories of a seed. One that fails is made shorter and printed, ready to be told again. */
export async function tellAll(seed: number, numRuns: number): Promise<void> {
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
  const { message } = errorInstance as Error;
  throw new Error(
    `${message}
To tell this story again: ${replayOf(seed, phones, counterexamplePath)}
The shortest story that breaks the same rule, ready for STORIES in stories.test.ts:
[${count}, ${JSON.stringify(shortest)}]`,
    { cause: errorInstance },
  );
}
