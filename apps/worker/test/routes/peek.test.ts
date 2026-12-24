import type { JoinPeekReply } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import { Usage } from '../../src/mw/usage';
import { apply } from '../helpers/apply';
import { dumpAll, ledger } from '../helpers/db';
import { fakeRateLimit, recordingDb } from '../helpers/fakes';
import {
  ANA,
  askPeek,
  BO,
  bystander,
  CY,
  DAY,
  DI,
  newId,
  peek,
  putAway,
  run,
  shared,
  shutLinks,
  WRONG,
} from '../helpers/join';
import { adds, op, seatNo, SECRET } from '../helpers/plan';
import { call, problemOf } from '../helpers/request';
import { given, log } from '../helpers/sync';

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** Everything a stranger sees of an answer. */
const seen = async (response: Response): Promise<unknown> => [
  response.status,
  [...response.headers],
  await response.text(),
];

describe('a peek at a group', () => {
  it('shows its name and the names that are free, in their order', async () => {
    const { g, ana } = await shared();
    const [gone, joined] = [seatNo(4), seatNo(5)] as const;
    await apply(ana, [
      adds(gone, 'Al', { g }),
      adds(joined, 'al', { g }),
      adds(seatNo(6), 'Zo\u{EB}', { g }),
      adds(seatNo(7), 'Bo', { g }),
    ]);
    await run("UPDATE seats SET status = 'removed' WHERE group_id = ?1 AND id = ?2", g, gone);
    await run(
      "UPDATE seats SET status = 'merged', merged_into = ?3 WHERE group_id = ?1 AND id = ?2",
      g,
      joined,
      BO,
    );
    expect(await peek(g)).toEqual({
      name: 'Lakeside cabin',
      seats: [
        { id: BO, name: 'Bo' },
        { id: seatNo(7), name: 'Bo' },
        { id: CY, name: 'Cy' },
        { id: DI, name: 'Di' },
        { id: seatNo(6), name: 'Zo\u{EB}' },
      ],
    });
  });

  it('writes nothing and counts nothing, also when it is refused', async () => {
    const { g } = await shared();
    const { cookie } = await bystander();
    const before = await dumpAll();
    const usage = new Usage();
    given({ usage });
    for (const secret of [SECRET, WRONG])
      for (const from of [undefined, cookie]) await askPeek(g, secret, from);
    expect(await dumpAll()).toEqual(before);
    expect(log.requests.map(({ rw }) => rw)).toEqual([0, 0, 0, 0]);
    expect(usage.take()).not.toHaveProperty('join_fail');
  });

  it('shows of a group that was put away until when it can come back, too', async () => {
    const { g } = await shared();
    await putAway(g);
    const seats = [
      { id: BO, name: 'Bo' },
      { id: CY, name: 'Cy' },
      { id: DI, name: 'Di' },
    ];
    const reply: JoinPeekReply = await peek(g);
    expect(reply).toEqual({
      deleted: true,
      restorable_until: TEST_EPOCH + 89 * DAY,
      name: 'Lakeside cabin',
      seats,
    });
    expect(JSON.stringify(reply)).not.toContain(ANA);
    // The last moment, and the one after it.
    given({}, TEST_EPOCH + 89 * DAY - 1);
    expect(await peek(g)).toEqual(reply);
    given({}, TEST_EPOCH + 89 * DAY);
    expect((await askPeek(g)).status).toBe(404);
  });

  it('stays in its budget', async () => {
    const { g } = await shared();
    const { cookie } = await bystander();
    // Not a peek: the names would be kept from it.
    await call('/api/health');
    expect((await askPeek(g, SECRET, cookie)).status).toBe(200);
    const budget = BUDGETS['POST /api/join/peek#open'];
    const { q, rr = 999, rw } = log.requests.at(-1) ?? {};
    expect([q, rw]).toEqual([budget?.queries, budget?.written]);
    expect(rr).toBeLessThanOrEqual(budget?.read ?? 0);
    expect(rr * 1.3).toBeGreaterThan(budget?.read ?? 0);
  });
});

describe('a link that does not open', () => {
  it('has one answer, whatever is wrong, with no name in it', async () => {
    const links = await shutLinks();
    const { cookie } = await bystander();
    const [first] = links;
    const answer = await seen(await askPeek(first?.g ?? '', first?.secret));
    expect(answer).toMatchObject({ 0: 404 });
    expect(JSON.stringify(answer)).toContain('not_found');
    for (const name of ['Lakeside', 'Bo', 'Di']) expect(JSON.stringify(answer)).not.toContain(name);
    for (const { why, g, secret } of links)
      for (const from of [undefined, cookie])
        expect(await seen(await askPeek(g, secret, from)), why).toEqual(answer);
  });

  it('costs the same statements, whatever is wrong', async () => {
    const links = await shutLinks();
    await askPeek(newId());
    const asked: Record<string, unknown> = {};
    for (const { why, g, secret } of links) {
      const db = recordingDb(ledger());
      given({ db: new CountingDb(db) });
      expect((await askPeek(g, secret)).status).toBe(404);
      asked[why] = db.calls.map((stmts) => stmts.map(({ sql }) => sql));
    }
    const [expected, ...others] = Object.values(asked);
    expect(expected).toHaveLength(2);
    for (const each of others) expect(each).toEqual(expected);
  });

  it('is not opened by what stands in for the secret of a group that has none', async () => {
    const { g } = await shared();
    await run('UPDATE groups SET link_secret = NULL WHERE id = ?1', g);
    for (const secret of ['-'.repeat(22), 'A'.repeat(22), '0'.repeat(22), 'null', ''])
      expect((await askPeek(g, secret)).status).not.toBe(200);
  });

  it('says nothing more in the log than that it was not found', async () => {
    const { g } = await shared();
    await askPeek(g, WRONG);
    const line = JSON.stringify(log.requests);
    expect(log.requests).toMatchObject([
      { route: '/api/join/peek', status: 404, code: 'not_found' },
    ]);
    for (const hidden of [g, WRONG, SECRET, 'Lakeside']) expect(line).not.toContain(hidden);
    expect(log.errors).toEqual([]);
  });
});

describe('who may ask', () => {
  it('is anyone, as often as one address may', async () => {
    const { g, ana } = await shared();
    expect((await askPeek(g, SECRET, ana.cookie)).status).toBe(200);
    const rate = fakeRateLimit(false);
    given({ rate });
    for (const path of ['/api/join/peek', '/api/join'])
      expect(
        await problemOf(await call(path, { method: 'POST', body: { group: g, secret: SECRET } })),
      ).toEqual([429, 'rate_limited']);
    expect(rate.asked.map(([group]) => group)).toEqual(['join', 'join']);
  });

  it.each([
    [{ group: 'x', secret: SECRET }],
    [{ group: newId(), secret: 'short' }],
    [{ group: newId() }],
    [{ group: newId(), secret: SECRET, more: 1 }],
  ])('has to send a link: %j', async (body) => {
    const response = await call('/api/join/peek', { method: 'POST', body });
    expect((await problemOf(response)).slice(0, 2)).toEqual([400, 'invalid']);
  });
});

describe('a group a member deleted', () => {
  it('opens for nobody by its link, and again once a member brought it back', async () => {
    const { g, ana } = await shared();
    await apply(ana, [op('group.delete', { g, b: 1 })]);
    expect((await askPeek(g)).status).toBe(404);
    await apply(ana, [op('group.restore', { g, b: 2 })]);
    expect(await peek(g)).toMatchObject({ name: 'Lakeside cabin' });
  });
});
