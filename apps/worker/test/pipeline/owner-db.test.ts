import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS, OWNER_STATEMENTS, type OwnerStatement } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OwnerDb } from '../../src/db/owner';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import { reply } from '../../src/mw/problem';
import { d1Db } from '../../src/ports/db';
import { defineRoute, type AuthLevel, type Ctx } from '../../src/route';
import { memoryLogger } from '../helpers/fakes';
import { callRoutes, problemOf } from '../helpers/request';
import { makeAccount, makeDevice } from '../helpers/world';

/** A list of statements that a test may add to; the Worker's own type forbids it. */
const list = OWNER_STATEMENTS as Record<string, OwnerStatement>;
const KINDS = 'SELECT kind FROM jobs ORDER BY kind';
const EMAILS = 'SELECT email FROM accounts';

let log = memoryLogger();
beforeEach(() => {
  log = memoryLogger();
  overrideDeps({ log, clock: testClock(TEST_EPOCH) });
  list['kinds'] = { sql: KINDS, shows: ['jobs.kind'] };
  list['ids'] = { sql: 'SELECT id FROM accounts', shows: ['accounts.id'] };
});
afterEach(() => {
  overrideDeps(null);
  for (const name of ['kinds', 'ids']) Reflect.deleteProperty(list, name);
});

/** Lets the owner call a route with this handler. */
async function runs(
  handler: (ctx: Ctx) => Promise<unknown>,
  auth: AuthLevel = 'owner',
): Promise<unknown[]> {
  const route = defineRoute({
    method: 'GET',
    path: '/api/probe',
    auth,
    body: null,
    limits: [],
    schema: null,
    ownerStatements: ['kinds'],
    handler: async (ctx) => {
      await handler(ctx);
      return reply(ctx, { ok: true });
    },
  });
  const account = await makeAccount({ role: 'owner' });
  const { cookie } = await makeDevice({ account, authAt: TEST_EPOCH });
  return problemOf(await callRoutes([route], '/api/probe', { cookie }));
}

/** A store of its own, behind an interface. */
interface Store {
  read(ctx: Ctx): Promise<unknown>;
}
class Emails implements Store {
  read(ctx: Ctx): Promise<unknown> {
    return ctx.deps.db.all(EMAILS);
  }
}
const { metaRead } = HOT_STATEMENTS;
const [first = ''] = [EMAILS];
let later = '';
later = EMAILS;
const store: Store = new Emails();

describe('the database of a route of the owner', () => {
  it('runs the statements that the route names, and counts them for the request', async () => {
    // The first request of an isolate asks for the version of the schema too.
    await runs(() => Promise.resolve());
    expect(await runs((ctx) => ctx.deps.db.all(KINDS))).toEqual([200, null]);
    const once = log.requests.at(-1)?.q ?? 0;
    await runs(async (ctx) => {
      const before = ctx.deps.db.left;
      await ctx.deps.db.batch([
        { sql: KINDS, params: [] },
        { sql: KINDS, params: [] },
      ]);
      expect(ctx.deps.db.left).toBe(before - 2);
    });
    expect(log.requests.at(-1)?.q).toBe(once + 1);
  });

  it.each<[string, (ctx: Ctx) => Promise<unknown>]>([
    ['a statement of another list', (ctx) => ctx.deps.db.all(HOT_STATEMENTS.metaRead, '[]')],
    ['one taken out of its list', (ctx) => ctx.deps.db.first(metaRead, '[]')],
    ['one out of an array', (ctx) => ctx.deps.db.run(first)],
    ['one that a variable got later', (ctx) => ctx.deps.db.all(later)],
    ['one behind an interface', (ctx) => store.read(ctx)],
    ['one that the route does not name', (ctx) => ctx.deps.db.all('SELECT id FROM accounts')],
    ['one with a comment', (ctx) => ctx.deps.db.all('/* a */ SELECT kind FROM jobs ORDER BY kind')],
    ['VALUES', (ctx) => ctx.deps.db.all('VALUES (1)')],
    ['lower case', (ctx) => ctx.deps.db.all('with a as (select 1) select * from a')],
    [
      'one in the middle of a batch',
      (ctx) =>
        ctx.deps.db.batch([
          { sql: KINDS, params: [] },
          { sql: EMAILS, params: [] },
        ]),
    ],
  ])('refuses %s', async (_, handler) => {
    expect(await runs(handler)).toEqual([500, 'internal', { rid: '' }]);
    expect(log.errors).toMatchObject([{ name: 'DbError', code: 'owner_statement' }]);
    // Any other route may run it: what refuses is the level.
    expect(await runs(handler, 'fresh')).toEqual([200, null]);
  });

  it('gives no receipts', async () => {
    overrideDeps({ log, clock: testClock(TEST_EPOCH), blobs: () => expect.unreachable() });
    expect(await runs((ctx) => Promise.resolve(expect(ctx.deps.blobs(1)).toBeNull()))).toEqual([
      200,
      null,
    ]);
  });

  it('shares the limit of the request with calls to other services', () => {
    const request = new CountingDb(d1Db(env.LEDGER), 5);
    const db = new OwnerDb(request, []);
    db.takeFetch(2);
    db.hold(1);
    expect([request.fetches, request.left, db.left]).toEqual([2, 2, 2]);
  });
});
