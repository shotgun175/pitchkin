import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import { KeptNames } from '../../src/write/names';
import { apply, type Who } from '../helpers/apply';
import { ledger } from '../helpers/db';
import { recordingDb } from '../helpers/fakes';
import {
  ANA,
  askJoin,
  askPeek,
  BO,
  CY,
  DI,
  newId,
  peek,
  run,
  shared,
  WRONG,
} from '../helpers/join';
import { adds, op, renames, seatNo, SECRET } from '../helpers/plan';
import { problemOf } from '../helpers/request';
import { given } from '../helpers/sync';

/** What one isolate keeps through a test. */
let names = new KeptNames();
beforeEach(() => {
  names = new KeptNames();
  given({ names });
});
afterEach(() => overrideDeps(null));

/** The ids that a peek shows, and whether it read the names from the ledger. */
async function shows(g: string, secret = SECRET, now = TEST_EPOCH): Promise<[string[], boolean]> {
  const db = recordingDb(ledger());
  given({ names, db: new CountingDb(db) }, now);
  const { seats } = await peek(g, secret);
  const asked = db.calls.flat().some(({ sql }) => sql.includes("status = 'active'"));
  return [seats.map(({ id }) => id), asked];
}

/** Claims a name as every write does it: with an op, which moves the head of the group. */
async function claim(g: string, seat: string, { account }: Who): Promise<void> {
  await run(
    `INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind, state, created_at)
    SELECT ?1, head_seq + 1, ?2, 'seat.claim', 'seat', ?3, 2, 1, 'account', '{}', 1 FROM groups WHERE id = ?1`,
    g,
    newId(),
    seat,
  );
  await run(
    'UPDATE seats SET account_id = ?3, rev = 2 WHERE group_id = ?1 AND id = ?2',
    g,
    seat,
    account,
  );
  await run('UPDATE groups SET head_seq = head_seq + 1 WHERE id = ?1', g);
}

describe('the names that an isolate keeps', () => {
  it('are read once for 30 seconds, and then once more', async () => {
    const { g } = await shared();
    expect(await shows(g)).toEqual([[BO, CY, DI], true]);
    expect(await shows(g)).toEqual([[BO, CY, DI], false]);
    expect(await shows(g, SECRET, TEST_EPOCH + 29_999)).toEqual([[BO, CY, DI], false]);
    expect(await shows(g, SECRET, TEST_EPOCH + 30_000)).toEqual([[BO, CY, DI], true]);
  });

  it('are shown to nobody whose secret was not right in that very request', async () => {
    const { g, ana } = await shared();
    await shows(g);
    for (const cookie of [undefined, ana.cookie]) {
      expect(await problemOf(await askPeek(g, WRONG, cookie))).toEqual([404, 'not_found']);
      expect(await problemOf(await askJoin(g, { seat: BO, secret: WRONG }, cookie))).toEqual([
        404,
        'not_found',
      ]);
    }
    // Nor is the secret among what is kept.
    expect(await shows(g)).toEqual([[BO, CY, DI], false]);
    const kept = names.of({ id: g, head_seq: 6, link_epoch: 1, epoch: 1 }, TEST_EPOCH);
    expect(kept).toHaveLength(4);
    expect(JSON.stringify(kept)).not.toContain(SECRET);
  });

  it('never hold back a name that was claimed, added or changed', async () => {
    const { g, ana } = await shared();
    await shows(g);
    await claim(g, BO, ana);
    expect(await shows(g)).toEqual([[CY, DI], true]);
    given({ names });
    expect(await problemOf(await askJoin(g, { seat: BO }))).toEqual([
      422,
      'rejected',
      { reason: 'seat_taken' },
    ]);
    await apply(ana, [adds(seatNo(7), 'Al', { g })]);
    expect(await shows(g)).toEqual([[seatNo(7), CY, DI], true]);
    await apply(ana, [renames(CY, 1, { name: 'Zed' }, { g })]);
    expect(await shows(g)).toEqual([[seatNo(7), DI, CY], true]);
    expect(JSON.stringify(await peek(g))).not.toContain(ANA);
  });

  it('are gone with a link that was reset and with a group that was deleted', async () => {
    const { g, ana } = await shared();
    await shows(g);
    const next = 'B'.repeat(22);
    await apply(ana, [op('link.reset', { g, link: { from: SECRET, to: next } })]);
    expect((await askPeek(g)).status).toBe(404);
    expect(await shows(g, next)).toEqual([[BO, CY, DI], true]);
    await apply(ana, [op('group.delete', { g, b: 1 })]);
    expect((await askPeek(g, next)).status).toBe(404);
    await run('UPDATE groups SET deleted_at = NULL, purging_at = 5 WHERE id = ?1', g);
    expect((await askPeek(g, next)).status).toBe(404);
  });

  it.each([
    ['the head', 'UPDATE groups SET head_seq = head_seq + 1 WHERE id = ?1'],
    ['the link', 'UPDATE groups SET link_epoch = link_epoch + 1 WHERE id = ?1'],
    ['the copy of the database', 'UPDATE groups SET epoch = epoch + 1 WHERE id = ?1'],
  ])('are read anew when %s alone moved', async (_, sql) => {
    const { g } = await shared();
    await shows(g);
    await run(sql, g);
    expect((await shows(g))[1]).toBe(true);
  });

  it('leave the memory once their time is over or the group moved on, whichever group is asked for', () => {
    const at = (id: string, head_seq = 1) => ({ id, head_seq, link_epoch: 1, epoch: 1 });
    names.keep(at('a'), 0, []);
    names.keep(at('b'), 10_000, []);
    names.keep(at('c'), 20_000, []);
    expect(names.of(at('c'), 29_999)).toEqual([]);
    expect(names.size).toBe(3);
    // Nobody asks for the first one any more: it may be erased.
    expect(names.of(at('c'), 30_000)).toEqual([]);
    expect(names.size).toBe(2);
    expect(names.of(at('c', 2), 30_000)).toBeNull();
    expect(names.size).toBe(1);
    names.keep(at('d'), 40_000, []);
    expect(names.size).toBe(1);
    expect(names.of(at('d'), 40_000)).toEqual([]);
  });

  it('are those of 100 groups at most, the oldest go first', () => {
    const at = (i: number) => ({ id: `g${i}`, head_seq: 1, link_epoch: 1, epoch: 1 });
    for (let i = 0; i < 100; i += 1) names.keep(at(i), 0, []);
    // Kept again, the first one is the newest.
    names.keep(at(0), 0, []);
    names.keep(at(100), 0, []);
    expect([0, 1, 2, 100].map((i) => names.of(at(i), 0) !== null)).toEqual([
      true,
      false,
      true,
      true,
    ]);
  });
});
