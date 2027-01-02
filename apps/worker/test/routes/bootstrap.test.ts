import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { newEntityId, type BootstrapReply } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import type { Db } from '../../src/ports/db';
import { apply, person, stored, visitor, type Who } from '../helpers/apply';
import { dumpAll, ledger } from '../helpers/db';
import { adds, bill, creates, op, puts, renames, seatNo } from '../helpers/plan';
import { askBoot, askHistory, boot, fillThings } from '../helpers/reads';
import { problemOf } from '../helpers/request';
import { fill, given, log, sync } from '../helpers/sync';
import { makeGrant, makeGroup, makeSeat } from '../helpers/world';

const rng = seededRng(12);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);
const [S0, S1] = [seatNo(0), seatNo(1)] as const;
const TODAY = '2026-10-15';

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** Ana's group with Bo in it, who is nobody's yet: 4 ops, no bill. */
async function started(): Promise<{ g: string; ana: Who }> {
  const [g, ana] = [newId(), await person()];
  await apply(ana, [{ ...creates(g), id: newId() }, adds(S1, 'Bo', { g })]);
  return { g, ana };
}

/** Runs a statement on the ledger. */
const run = (sql: string, ...values: (string | number | null)[]): Promise<unknown> =>
  env.LEDGER.prepare(sql)
    .bind(...values)
    .run();

/** What a device's row counts for today, and the counters there are. */
async function counted(who: Who): Promise<unknown[]> {
  const { devices, counters } = await dumpAll();
  const device = devices.find(({ id }) => id === who.device);
  return [
    device?.['rows_day'] ?? null,
    device?.['rows_n'],
    counters
      .filter(({ bucket }) => (bucket as string).includes(who.device))
      .map(({ bucket, n }) => [(bucket as string).split(':')[0], n]),
  ];
}

describe('a group loaded from the start', () => {
  it('brings 650 things in 300, 300 and 50, the deleted ones too', async () => {
    const { g, ana } = await started();
    await fillThings(g, 654);
    const pages: BootstrapReply[] = [];
    for (let after: string | null | undefined; after !== null;) {
      const page = await boot(ana, g, after);
      pages.push(page);
      ({ after } = page);
    }
    expect(pages.map(({ ops }) => ops.length)).toEqual([300, 300, 50]);
    expect(pages.map(({ after }) => after)).toEqual([
      pages[0]?.ops.at(-1)?.entity_id,
      pages[1]?.ops.at(-1)?.entity_id,
      null,
    ]);
    expect(pages.map(({ first }) => first === null)).toEqual([false, true, true]);
    for (const page of pages) expect(page).toMatchObject({ g, head_seq: 654, epoch: 1 });
    const { entities, ops } = await stored(g);
    expect(pages.flatMap((page) => page.ops)).toEqual(
      entities.map(({ last_seq }) => ops[last_seq - 1]),
    );
    expect(entities.filter(({ deleted }) => deleted === 1).length).toBeGreaterThan(90);
  });

  it('ends on a page that is just full', async () => {
    const { g, ana } = await started();
    await fillThings(g, 304);
    const { ops, after } = await boot(ana, g);
    expect([ops.length, after]).toEqual([300, null]);
  });

  it.each([
    ['in the middle', 17],
    ['at its first thing', 0],
    ['at its last thing', 39],
  ])('fails rather than call a group whole that has lost an op %s', async (_where, at) => {
    const { g, ana } = await started();
    await fillThings(g, 44);
    const lost = (await stored(g)).entities[at];
    await run('DELETE FROM ops WHERE group_id = ?1 AND seq = ?2', g, lost?.last_seq ?? 0);
    const response = await askBoot(ana, g);
    expect((await problemOf(response)).slice(0, 2)).toEqual([500, 'internal']);
    expect(log.errors).toEqual([{ rid: '', name: 'InternalError', code: 'pull_order' }]);
    // What it read is counted all the same.
    expect((await counted(ana))[1]).toBeGreaterThan(0);
  });

  it('is whole also when a bill lands while its last page is read', async () => {
    const { g, ana } = await started();
    await fillThings(g, 44);
    const inner = ledger();
    const e = newId();
    let landed = 0;
    // Somebody else adds a bill between the page and the look for what the page left out.
    const db: Db = {
      ...inner,
      run: async (...args) => {
        if (args[0] === HOT_STATEMENTS.entityAfter && landed === 0) {
          landed += 1;
          const { results } = await apply(ana, [puts(e, 0, bill(e, [S0, S1]), { g })]);
          expect(results.map(({ status }) => status)).toEqual([200]);
        }
        return inner.run(...args);
      },
    };
    given({ db: new CountingDb(db) });
    const page = await boot(ana, g);
    expect([landed, page.after, page.ops.length]).toEqual([1, null, 40]);
    expect(log.errors).toEqual([]);
    // The bill is above the head that the page says, so the next sync brings it.
    const { ops } = await sync(ana, { cursors: { [g]: page.head_seq } });
    expect(ops.map(({ entity_id }) => entity_id)).toEqual([e]);
  });

  it('asks once more, for a row, only on its last page', async () => {
    const { g, ana } = await started();
    await fillThings(g, 354);
    const queries = async (after?: string): Promise<[string | null, number]> => {
      const page = await boot(ana, g, after);
      return [page.after, log.requests.at(-1)?.q ?? 0];
    };
    const [after, first] = await queries();
    const [end, last] = await queries(after ?? '');
    expect([end, last]).toEqual([null, BUDGETS['GET /api/groups/:group/bootstrap#later']?.queries]);
    expect(first + 1).toBe(BUDGETS['GET /api/groups/:group/bootstrap#first']?.queries);
  });

  it('brings on its first page what the others lack', async () => {
    const { g, ana } = await started();
    const e = newId();
    await apply(ana, [puts(e, 0, bill(e, [S0, S1]), { g })]);
    await apply(ana, [
      renames(S1, 1, { hh: 'Lee' }, { g }),
      op('group.set', { g, b: 1, p: { simp: 1 } }),
    ]);
    await run(
      `INSERT INTO files (owner_id, id, status, purpose, entity_id, slot, parts, mime, bytes, sha256, width,
        height, scan_status, scan, created_by_seat, created_by_device, created_at)
      VALUES (?1, ?2, 'ready', 'receipt', ?3, 1, 2, 'image/jpeg', 900, x'01', 30, 40, 'done', '{}', ?4, 'alias', 5)`,
      g,
      newId(),
      e,
      S0,
    );
    await run(
      "INSERT INTO files (owner_id, id, status) VALUES (?1, ?2, 'ready')",
      newId(),
      newId(),
    );
    const { ops } = await stored(g);
    const reply = await boot(ana, g);
    expect(reply).toMatchObject({ head_seq: 7, epoch: 1, after: null });
    expect(reply.ops).toEqual([ops[4]]);
    const { first } = reply;
    expect(first?.group).toEqual(ops[6]);
    expect(first?.recent).toEqual([...ops].reverse());
    expect(first?.balances).toEqual({ USD: { [S0]: 500, [S1]: -500 } });
    const rest = { st: 'active', into: null };
    expect(first?.seats).toEqual([
      { id: S0, name: 'Ana', hh: null, acct: ana.account, ...rest, rev: 2, last_seq: 3 },
      { id: S1, name: 'Bo', hh: 'Lee', acct: null, ...rest, rev: 2, last_seq: 6 },
    ]);
    // Where the bytes are and what a scan read are no phone's business here.
    expect(first?.files).toEqual([
      {
        id: expect.any(String) as string,
        status: 'ready',
        purpose: 'receipt',
        entity_id: e,
        parts: 2,
        mime: 'image/jpeg',
        bytes: 900,
        width: 30,
        height: 40,
        pages: null,
        scan_status: 'done',
        created_by_seat: S0,
        created_by_device: 'alias',
        created_at: 5,
        detached_at: null,
        purged_at: null,
      },
    ]);
  });

  it('names the epoch of the group, and everybody who was ever in it', async () => {
    const { g, ana } = await started();
    const [gone, merged] = [seatNo(2), seatNo(3)];
    await apply(ana, [adds(gone, 'Cy', { g }), adds(merged, 'Di', { g })]);
    await run('UPDATE groups SET epoch = 2 WHERE id = ?1', g);
    await run("UPDATE seats SET status = 'removed' WHERE group_id = ?1 AND id = ?2", g, gone);
    await run(
      "UPDATE seats SET status = 'merged', merged_into = ?3 WHERE group_id = ?1 AND id = ?2",
      g,
      merged,
      S1,
    );
    const { epoch, first } = await boot(ana, g);
    // By another epoch a phone finds out that the group was restored.
    expect(epoch).toBe(2);
    // They come in no order, and an index more could change it.
    expect(first?.seats.map(({ id, st, into }) => [id, st, into]).sort()).toEqual([
      [S0, 'active', null],
      [S1, 'active', null],
      [gone, 'removed', null],
      [merged, 'merged', S1],
    ]);
  });

  it('has the latest 100 ops, and the op of the settings however old it is', async () => {
    const { g, ana } = await started();
    await fill(g, 250);
    const { first } = await boot(ana, g);
    expect(first?.recent.map(({ seq }) => seq)).toEqual(
      Array.from({ length: 100 }, (_, i) => 250 - i),
    );
    expect(first?.group).toMatchObject({ seq: 1, kind: 'group.create' });
  });

  it('stops before 512 KB of text, but never before its first op', async () => {
    const { g, ana } = await started();
    // Eight of these and the last pass the limit, and the last alone does.
    await fillThings(g, 13, 60_000);
    await fillThings(g, 15, 600_000);
    const page = async (after?: string): Promise<[number[], number[]]> => {
      const { ops, first } = await boot(ana, g, after);
      return [ops.map(({ seq }) => seq), (first?.recent ?? []).map(({ seq }) => seq)];
    };
    // Number 7 and 14 are deleted and weigh next to nothing.
    const [ids, recent] = await page();
    expect(ids).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(recent).toEqual([15]);
    const { ops } = await stored(g);
    expect(await page(ops[13]?.entity_id)).toEqual([[15], []]);
  });

  it('passes on what is stored as it is', async () => {
    const { g, ana } = await started();
    await fillThings(g, 5);
    const { entities } = await stored(g);
    const state = `{"on":"${entities[0]?.id ?? ''}",  "text":"${'\u{20ac}'}\\u2028\\""}`;
    await run('UPDATE ops SET state = ?2 WHERE group_id = ?1 AND seq = 5', g, state);
    const text = await (await askBoot(ana, g)).text();
    expect(text.split(state)).toHaveLength(3);
  });

  it('is of the head it was read at, so an op that lands meanwhile is pulled later', async () => {
    const { g, ana } = await started();
    const e = newId();
    const inner = ledger();
    let landed = false;
    // The bill lands after the membership was read and before the page is.
    const batch: Db['batch'] = async (stmts) => {
      if (!landed) {
        landed = true;
        await apply(ana, [puts(e, 0, bill(e, [S0, S1]), { g })]);
      }
      return inner.batch(stmts);
    };
    given({ db: new CountingDb({ ...inner, batch }) });
    const reply = await boot(ana, g);
    expect(landed).toBe(true);
    expect([reply.head_seq, reply.first?.balances]).toEqual([4, {}]);
    expect(reply.ops.map(({ seq }) => seq)).toEqual([5]);
    given();
    const { ops } = await sync(ana, { cursors: { [g]: reply.head_seq } });
    expect(ops.map(({ seq }) => seq)).toEqual([5]);
  });

  it('is not found when it was erased while it was read', async () => {
    const { g, ana } = await started();
    const inner = ledger();
    const batch: Db['batch'] = async (stmts) => {
      await run('DELETE FROM ops WHERE group_id = ?1', g);
      return inner.batch(stmts);
    };
    given({ db: new CountingDb({ ...inner, batch }) });
    expect(await problemOf(await askBoot(ana, g))).toEqual([404, 'not_found']);
  });

  it('works for a deleted group, and not for one that is being erased', async () => {
    const { g, ana } = await started();
    await apply(ana, [op('group.delete', { g, b: 1 })]);
    expect((await boot(ana, g)).first?.group).toMatchObject({ state: { del: 1 } });
    await run('UPDATE groups SET purging_at = 5 WHERE id = ?1', g);
    expect(await problemOf(await askBoot(ana, g))).toEqual([404, 'not_found']);
  });
});

describe('who may load a group', () => {
  it('is only a member; anybody else learns nothing', async () => {
    const { g, ana } = await started();
    const stranger = await person();
    const before = await dumpAll();
    const none = await askBoot(ana, newId());
    const answer = [none.status, [...none.headers], await none.text()];
    for (const who of [stranger, await visitor()])
      for (const ask of [askBoot(who, g), askBoot(who, g, newId()), askHistory(who, g, 3)]) {
        const refused = await ask;
        expect([refused.status, [...refused.headers], await refused.text()]).toEqual(answer);
      }
    expect(answer[0]).toBe(404);
    const alone: Who = { device: '', account: null, cookie: '' };
    expect((await askBoot(alone, g)).status).toBe(401);
    const now = await dumpAll();
    expect([now.counters, now.groups]).toEqual([before.counters, before.groups]);
  });

  it.each(['', 'x', '0199F2A0-0000-7000-8000-000000000001', `${'a'.repeat(9)}`])(
    'does not take %j for an id',
    async (after) => {
      const { g, ana } = await started();
      expect((await problemOf(await askBoot(ana, g, after))).slice(0, 2)).toEqual([400, 'invalid']);
      expect(await counted(ana)).toEqual([null, 0, []]);
    },
  );
});

describe('how much a device may load', () => {
  it('is 3 whole groups of each a day, however many pages they have', async () => {
    const { g, ana } = await started();
    await fillThings(g, 604);
    const other = newId();
    await apply(ana, [{ ...creates(other), id: newId() }]);
    for (let i = 0; i < 2; i += 1) await boot(ana, g);
    const { after } = await boot(ana, g);
    const refused = await askBoot(ana, g);
    expect(refused.headers.get('retry-after')).toBe('86400');
    expect(await problemOf(refused)).toEqual([429, 'daily_cap']);
    const next = await boot(ana, g, after ?? '');
    expect([next.ops.length, next.after !== null]).toEqual([300, false]);
    await boot(ana, other);
    given({}, TEST_EPOCH + 86_400_000);
    await boot(ana, g);
  });

  it('ends with the rows of the day on both routes, and its sync goes on', async () => {
    const { g, ana } = await started();
    await run('UPDATE devices SET rows_day = ?2, rows_n = 99999 WHERE id = ?1', ana.device, TODAY);
    await boot(ana, g);
    const before = await dumpAll();
    for (const ask of [askBoot(ana, g), askBoot(ana, g, newId()), askHistory(ana, g, 3)]) {
      const refused = await ask;
      expect(refused.headers.get('retry-after')).toBe('86400');
      expect(await problemOf(refused)).toEqual([429, 'daily_cap']);
    }
    expect(await dumpAll()).toEqual(before);
    expect((await sync(ana, { cursors: { [g]: 4 } })).groups).toHaveLength(1);
  });

  it('adds what the page read to the rows of the day, and writes nothing else', async () => {
    const { g, ana } = await started();
    await fillThings(g, 14);
    const before = await dumpAll();
    await boot(ana, g);
    // All that the request read, as the database counts it, but for the row where the count is.
    const [day, rows, counters] = await counted(ana);
    expect([day, counters]).toEqual([TODAY, [['bootstrap', 1]]]);
    expect(rows).toBe((log.requests.at(-1)?.rr ?? 0) - 1);
    // 10 things and their ops, 2 names, 14 latest ops and the op of the settings, most of them twice.
    expect(rows).toBeGreaterThan(2 * (20 + 14));
    const { after: none, ops } = await boot(ana, g, newId());
    expect([none, ops]).toEqual([null, []]);
    const now = await dumpAll();
    for (const [table, held] of Object.entries(now))
      if (table !== 'counters' && table !== 'devices')
        expect(held, table).toEqual(before[table as keyof typeof before]);
  });

  it('costs next to nothing once it is used up, with 1 group and with 40', async () => {
    const reads: Record<string, number> = {};
    for (const [name, groups] of [
      ['account 1', 1],
      ['account 40', 40],
      ['guest 1', 1],
      ['guest 40', 40],
    ] as const) {
      const guest = name.startsWith('guest');
      const who = guest ? await visitor() : await person();
      const ids: string[] = [];
      for (let i = 0; i < groups; i += 1) {
        const g = await makeGroup();
        const seat = await makeSeat(g, guest ? {} : { account: who.account as string });
        if (guest) await makeGrant(who.device, g, seat);
        ids.push(g);
      }
      const [g = ''] = ids;
      await run(
        'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, ?2, 3, ?3)',
        `bootstrap:${g}:${who.device}`,
        Date.UTC(2026, 9, 15),
        Date.UTC(2026, 9, 16),
      );
      const before = await dumpAll();
      given();
      for (let i = 0; i < 250; i += 1) {
        const refused = await askBoot(who, g);
        if (refused.status !== 429) throw new Error('not refused');
      }
      const lines = log.requests;
      expect(lines).toHaveLength(250);
      expect(Math.max(...lines.map(({ rw }) => rw))).toBe(0);
      expect(await dumpAll()).toEqual(before);
      reads[name] = Math.max(...lines.map(({ rr }) => rr));
    }
    expect(reads['account 1']).toBeLessThanOrEqual(9);
    expect(reads['guest 1']).toBeLessThanOrEqual(12);
    expect(reads['account 40']).toBe(reads['account 1']);
    expect(reads['guest 40']).toBe(reads['guest 1']);
  }, 60_000);
});

describe('the budget of a page', () => {
  it.each([
    // A page that ends its group costs the most: it also looks whether it left anything out.
    ['first', 'the only page of a group', 304, null],
    ['later', 'the last of three', 904, 599],
  ] as const)(
    'stays in the budget of the %s page, also as %s',
    async (scenario, _as, n, before) => {
      const { g, ana } = await started();
      await fillThings(g, n);
      // The first request of an isolate also reads which environment it is in.
      await sync(ana);
      const from = before === null ? undefined : (await stored(g)).entities[before]?.id;
      const page = await boot(ana, g, from);
      expect([page.ops.length, page.after]).toEqual([300, null]);
      const budget = BUDGETS[`GET /api/groups/:group/bootstrap#${scenario}`];
      const { q = 99, rr = 99_999, rw = 99_999 } = log.requests.at(-1) ?? {};
      expect([q, rw]).toEqual([budget?.queries, budget?.written]);
      expect(rr).toBeLessThanOrEqual(budget?.read ?? 0);
      expect(rr * 1.3).toBeGreaterThan(budget?.read ?? 0);
    },
  );

  it('is no more for a page that others follow', async () => {
    const { g, ana } = await started();
    await fillThings(g, 1_004);
    await sync(ana);
    for (const [scenario, after] of [
      ['first', undefined],
      ['later', (await stored(g)).entities[299]?.id],
    ] as const) {
      const page = await boot(ana, g, after);
      expect([page.ops.length, page.after === null]).toEqual([300, false]);
      const budget = BUDGETS[`GET /api/groups/:group/bootstrap#${scenario}`];
      const { q = 99, rr = 99_999, rw = 99_999 } = log.requests.at(-1) ?? {};
      expect([scenario, q + 1, rw]).toEqual([scenario, budget?.queries, budget?.written]);
      expect(rr).toBeLessThanOrEqual(budget?.read ?? 0);
    }
  });
});
