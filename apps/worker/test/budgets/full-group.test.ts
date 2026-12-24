import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import { overrideDeps } from '../../src/deps';
import { visitor } from '../helpers/apply';
import { ANA, askJoin, askPeek, BO, newId, run, shared } from '../helpers/join';
import { call, problemOf } from '../helpers/request';
import { given, log } from '../helpers/sync';
import { KeptNames } from '../../src/write/names';

beforeEach(() => given({ names: new KeptNames() }));
afterEach(() => overrideDeps(null));

/** What one address may send in a day without a session: the pre-filter lets 30 a minute through. */
const A_DAY = 30 * 60 * 24;
/** The rows that the free plan reads in a day. */
const DAY_ROWS = 5_000_000;

/** A group with as many names as one may have, a guest's place in all currencies but none to add. */
async function full(names: number): Promise<string> {
  const { g } = await shared();
  await run(
    `WITH RECURSIVE n (i) AS (SELECT 4 UNION ALL SELECT i + 1 FROM n WHERE i < ?2 - 1)
    INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
    SELECT ?1, printf('s%09d', i), 'Name ' || i, 'active', 1, 1, 'made-' || i, 1 FROM n`,
    g,
    names,
  );
  return g;
}

/** Holds the last request against its budget: the rows read have a quarter to spare. */
function within(scenario: string): number {
  const budget = BUDGETS[scenario];
  const { q, rr = 999, rw } = log.requests.at(-1) ?? {};
  expect({ queries: q, read: Math.ceil(rr * 1.25), written: rw }, scenario).toEqual(budget);
  return rr;
}

describe('a stranger with the link of a group that has as many names as one may have', () => {
  it('pays for the names once, and then a few rows for each peek', async () => {
    const g = await full(200);
    await call('/api/health');
    const first = await (await askPeek(g)).json();
    within('POST /api/join/peek#full');
    const again = await askPeek(g);
    expect(await again.json()).toEqual(first);
    // All that one address may ask in a day is less than a twentieth of the day's rows.
    expect(within('POST /api/join/peek#full-again') * A_DAY).toBeLessThan(DAY_ROWS / 20);
  });

  it('reads none of them with a join that is refused for its name', async () => {
    const g = await full(200);
    await call('/api/health');
    const phone = await visitor(g, BO);
    for (const cookie of [undefined, phone.cookie]) {
      const refused = await askJoin(g, { seat: ANA }, cookie);
      expect(await problemOf(refused)).toEqual([422, 'rejected', { reason: 'seat_taken' }]);
      expect(log.requests.at(-1)).toMatchObject({ rw: 0 });
      if (cookie === undefined)
        expect(within('POST /api/join#full-refused') * A_DAY).toBeLessThan(DAY_ROWS / 15);
      else expect(log.requests.at(-1)?.rr).toBeLessThanOrEqual(12);
    }
  });

  it('counts them once for a new name that has no room, and then no more', async () => {
    const g = await full(200);
    await call('/api/health');
    for (const scenario of ['full-no-room', 'full-no-room-again']) {
      const refused = await askJoin(g, { newSeatName: 'Eve' });
      expect(await problemOf(refused)).toEqual([422, 'rejected', { reason: 'seat_cap' }]);
      const read = within(`POST /api/join#${scenario}`);
      if (scenario.endsWith('again')) expect(read * A_DAY).toBeLessThan(DAY_ROWS / 15);
    }
  });

  it('joins as one of them for a few rows', async () => {
    const g = await full(200);
    await call('/api/health');
    expect((await askJoin(g, { seat: BO })).status).toBe(200);
    within('POST /api/join#full-listed');
  });

  it('adds the last name that a link may for all of them once', async () => {
    const g = await full(149);
    await call('/api/health');
    expect((await askJoin(g, { newSeatName: 'Eve' })).status).toBe(200);
    within('POST /api/join#full-new-name');
  });

  it('learns as little as before from a link that does not open', async () => {
    const g = await full(200);
    await askPeek(g);
    for (const group of [g, newId()]) {
      expect((await askPeek(group, 'Z'.repeat(22))).status).toBe(404);
      expect(log.requests.at(-1)?.q).toBe(2);
    }
  });
});
