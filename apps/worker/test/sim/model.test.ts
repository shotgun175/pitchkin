import { COMMANDS } from '@pitchkin/testkit/sync-sim';
import { describe, expect, inject, it } from 'vitest';
import { peak, PER_STORY, SEEDS, share, tally, tellAll } from './hear';

// The other stories are in a file of their own, so that the two can run side by side.
describe('phones against the real server', () => {
  it.each(SEEDS)('the stories of seed %i', { timeout: 600_000 + share * PER_STORY }, (seed) =>
    tellAll(seed, share),
  );

  it(
    'has every command do something in them',
    { skip: inject('simRuns') < 100 },
    async ({ annotate }) => {
      await annotate(JSON.stringify({ ...peak, ...Object.fromEntries(tally) }));
      expect(Object.keys(COMMANDS).filter((name) => !tally.has(name))).toEqual([]);
    },
  );
});
