import { env } from 'cloudflare:workers';
import { testClock } from '@pitchkin/testkit';
import * as v from 'valibot';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeDeps, overrideDeps } from '../../src/deps';
import { runDispatcher } from '../../src/jobs/dispatcher';
import { MAX_FAILURES } from '../../src/jobs/lease';
import { consoleLogger, type InternalCode } from '../../src/ports/logger';
import type { Ctx, RouteDef } from '../../src/route';
import { ROUTES } from '../../src/routes';
import { InternalError } from '../../src/write/internal';
import type { Actor } from '../authz/actors';
import { keepLedger, takeChanges } from '../authz/ledger';
import { ACTOR_FIELDS, keyOf, MATRIX, nameOf } from '../authz/matrix';
import { REQUESTS, type Sent } from '../authz/requests';
import { prepare } from '../authz/sending';
import { buildWorld, PLACES, type World } from '../authz/world';
import { consoleLines } from '../helpers/fakes';
import { fakeJob, jobsOf, queue, QUIET } from '../helpers/jobs';
import { call, callRoutes, type CallOptions } from '../helpers/request';
import { rowsOf } from '../helpers/signin';

/** A word that nothing but a request or an error of these tests holds. */
const SENTINEL = 'Sentinel7Zq';

/** The fields of the line of a request, and of that of a failure. */
const REQUEST_KEYS = [
  ...['rid', 'route', 'method', 'status', 'code', 'q', 'rr', 'rw', 'ext', 'kind', 'dev', 'cold'],
  ...['ms', 'env', 'build'],
];
const ERROR_KEYS = ['rid', 'name', 'code'];

let world: World;
beforeAll(async () => {
  prepare();
  world = await buildWorld();
  await keepLedger();
}, 60_000);
afterEach(async () => {
  vi.restoreAllMocks();
  overrideDeps(null);
  await takeChanges();
});

/** Every text in a value, its keys among them. */
function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, each]) => [key, ...textsIn(each)]);
}

/** What no line may hold: ids and texts of every group, and what is secret or personal of everybody. */
function secretsOf({ groups, people, host, claimer }: World): string[] {
  const ofGroups = PLACES.flatMap((place) => {
    const { g, name, link, oldLink, invite, free, changed, comment } = groups[place];
    return [g, name, link, oldLink, invite.id, invite.secret, free.name, changed.e, comment.e];
  });
  const ofPeople = [...Object.values(people), host, claimer].flatMap((person) => [
    ...[person.device, person.account, person.cookie, person.cookie?.split('.')[1], person.code],
    ...[person.email, person.subject, person.name, person.passkey?.id],
    ...[person.phone, person.contact],
  ]);
  return [...ofGroups, ...ofPeople].flatMap((text) => (text ? [text] : []));
}

/** What a request sent that no line may show: every longer text of its body, its path and its cookies. */
const sentTexts = ({ body, path, ceremony }: Sent): string[] =>
  [...textsIn(body), ...path.split(/[/?=&]/), ceremony ?? ''].filter(
    (text) => text.length >= 9 && !ROUTES.some((route) => route.path.includes(text)),
  );

/** The lines that were printed, each checked to be one text of JSON on one line. */
function linesOf(printed: unknown[][]): Record<string, unknown>[] {
  return printed.map((parts) => {
    expect(parts).toHaveLength(1);
    expect(parts[0]).toBeTypeOf('string');
    expect(parts[0]).not.toContain('\n');
    return JSON.parse(parts[0] as string) as Record<string, unknown>;
  });
}

/** Checks that nothing of a list is in a text. */
function expectNone(text: string, secrets: readonly string[]): void {
  expect(secrets.filter((secret) => text.includes(secret))).toEqual([]);
}

/** The request of a row of the matrix, from somebody. */
async function requestOf(key: string, as: Actor): Promise<{ sent: Sent; options: CallOptions }> {
  const { people, groups } = world;
  const place = MATRIX.find((row) => keyOf(row) === key)?.on?.own ?? 'own';
  const setting = { world, person: people[as], group: groups[place], stranger: groups.other };
  const sent = await REQUESTS[key]?.({ ...setting, config: prepare() });
  if (sent === undefined) throw new Error('no such request');
  const cookies = [`pk_s=${people[as].cookie}`, sent.ceremony ?? []].flat().join('; ');
  const headers = { cookie: cookies, 'cf-ray': '8f0c1d2e3f-IAD', 'user-agent': SENTINEL };
  return { sent, options: { method: sent.method, body: sent.body, headers } };
}

/** What came of a request: its answer with the headers, and what the console got. */
type Printed = {
  status: number;
  answer: string;
  lines: Record<string, unknown>[];
  all: string;
};

/** Does something with the real logger in place, and gives what it printed. */
async function whilePrinting<T>(
  work: () => Promise<T>,
): Promise<{ result: T; lines: Printed['lines']; all: string }> {
  const printed = consoleLines();
  const result = await work();
  const all = JSON.stringify(printed);
  const lines = linesOf(printed);
  vi.restoreAllMocks();
  return { result, lines, all };
}

/** Sends a request to the Worker as it is, or to one whose routes were changed. */
async function sendTo(
  { sent, options }: { sent: Sent; options: CallOptions },
  routes?: readonly RouteDef[],
): Promise<Printed> {
  prepare(sent.passwordAt, consoleLogger);
  const { result, lines, all } = await whilePrinting(() =>
    routes === undefined ? call(sent.path, options) : callRoutes(routes, sent.path, options),
  );
  const answer = [await result.text(), ...[...result.headers].flat()].join('\n');
  return { status: result.status, answer, lines, all };
}

/**
 * Checks what a request printed: some failures, then its own line, each with its own fields and nothing
 * of what was sent, of what is stored, or of the error.
 */
function expectClean(
  { lines, all }: Printed,
  sent: Sent,
  route: string,
  failures: readonly { name: string; code: string }[] = [],
): void {
  const [last, ...others] = [...lines].reverse();
  expect(others.reverse()).toEqual(failures.map((each) => ({ rid: '8f0c1d2e3f-IAD', ...each })));
  for (const line of others) expect(Object.keys(line).sort()).toEqual([...ERROR_KEYS].sort());
  expect(Object.keys(last ?? {}).sort()).toEqual([...REQUEST_KEYS].sort());
  expect(`${String(last?.['method'])} ${String(last?.['route'])}`).toBe(route);
  expectNone(all, [SENTINEL, ...secretsOf(world), ...sentTexts(sent)]);
}

/** Every text field of a value filled with the sentinel. */
function filled(value: unknown): unknown {
  if (typeof value === 'string') return `${SENTINEL}-${value.slice(0, 8)}`;
  if (Array.isArray(value)) return value.map(filled);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, filled(each)]));
}

/** An error that quotes all that a handler knows, in each place where a line could take it from. */
function quoting(input: unknown, { req, params, session }: Ctx): Error {
  const known = JSON.stringify([SENTINEL, input, req.url, params, session, [...req.headers]]);
  return Object.assign(new Error(known, { cause: known }), { code: known, details: known });
}

/** The requests of the matrix that a handler sees: all but those that a schema refuses. */
const KEYS = Object.keys(REQUESTS);
const HANDLED = KEYS.filter((key) => !key.endsWith(ACTOR_FIELDS));
const routeOf = (key: string): string => key.slice(0, key.indexOf(','));
/** The plain request of each route. */
const PLAIN = ROUTES.map((route) => `${nameOf(route)}, base`);

/** The routes, each changed. */
const changed = (change: (route: RouteDef) => Partial<RouteDef>): RouteDef[] =>
  ROUTES.map((route) => ({ ...route, ...change(route) }));

describe('the line of a request', () => {
  it.each(KEYS)('%s: is one, and holds nothing that was sent or stored', async (key) => {
    for (const as of ['accountFresh', 'guestOther'] as const) {
      const request = await requestOf(key, as);
      const printed = await sendTo(request);
      expect(printed.status).toBeLessThan(500);
      expectClean(printed, request.sent, routeOf(key));
      // Some requests change the world first, and find it as it was only once it is put back.
      await takeChanges();
    }
  });

  it.each(PLAIN)(
    '%s: holds nothing of a body or a path of other texts, nor does the answer',
    async (key) => {
      const { sent, options } = await requestOf(key, 'accountFresh');
      const path = sent.path.replace(/(?<=\/groups\/)[^/]+/, `${SENTINEL}-group`);
      const body = filled(sent.body);
      const query = path.includes('?') ? '&' : '?';
      const other = { ...sent, body, path: `${path}${query}${SENTINEL}=${SENTINEL}` };
      const printed = await sendTo({ sent: other, options: { ...options, body } });
      expect(printed.status).toBeLessThan(500);
      expectClean(printed, other, routeOf(key));
      // A strict body names the key that it does not know, but no value.
      if (sent.body !== undefined) expectNone(printed.answer, [SENTINEL]);
    },
  );

  it('says of an unknown path only that there is none', async () => {
    const { sent, options } = await requestOf(PLAIN[0] as string, 'accountFresh');
    const other = { ...sent, path: `/api/${SENTINEL}/${world.groups.own.g}` };
    const printed = await sendTo({ sent: other, options });
    expect(printed.status).toBe(404);
    expectClean(printed, { ...other, path: '' }, 'GET unmatched');
    expectNone(printed.answer, [SENTINEL, world.groups.own.g]);
  });

  it('holds nothing of why a group is gone, nor of who the phone is told it is', async () => {
    const { sent, options } = await requestOf(
      'POST /api/sync, a pull of a group that never was',
      'accountFresh',
    );
    const printed = await sendTo({ sent, options });
    const reply = JSON.parse(printed.answer.split('\n')[0] as string) as {
      me: { account: string; tag: string };
      gone: { g: string; why: string }[];
    };
    const [gone] = reply.gone;
    const { me } = reply;
    expect(gone?.why).toBeTypeOf('string');
    expectClean(printed, sent, 'POST /api/sync');
    expectNone(printed.all, [gone?.g ?? '', gone?.why ?? '', me.tag, me.account]);
  });
});

describe('the line of a failure', () => {
  /** What an answer says of a failure of the Worker's own. */
  const expectInternal = ({ status, answer }: Printed, sent: Sent): void => {
    expect(status).toBe(500);
    expect(answer).toContain('"code":"internal"');
    expectNone(answer, [SENTINEL, ...secretsOf(world), ...sentTexts(sent)]);
  };

  it.each(HANDLED)('%s: tells nothing of what its handler threw', async (key) => {
    const routes = changed(({ auth }) => ({
      // Also a request about a group that the caller is not in comes as far as the handler here.
      auth: auth === 'member' ? 'device' : auth,
      handler: (ctx: Ctx, input: unknown) => Promise.reject(quoting(input, ctx)),
    }));
    // Somebody who may use every route.
    const request = await requestOf(
      key,
      routeOf(key).includes('/owner') ? 'ownerFresh' : 'accountFresh',
    );
    const printed = await sendTo(request, routes);
    expectInternal(printed, request.sent);
    expectClean(printed, request.sent, routeOf(key), [{ name: 'Error', code: 'unknown' }]);
  });

  const checkedRoutes = ROUTES.filter((route) => route.schema !== null).map(
    (route) => `${nameOf(route)}, base`,
  );
  it.each(checkedRoutes)('%s: tells nothing of what its validator threw', async (key) => {
    const routes = changed(() => ({
      schema: () =>
        v.custom((input) => {
          throw new Error(`${SENTINEL} ${JSON.stringify(input)}`);
        }),
    }));
    const request = await requestOf(key, 'accountFresh');
    const printed = await sendTo(request, routes);
    expectInternal(printed, request.sent);
    expectClean(printed, request.sent, routeOf(key), [{ name: 'Error', code: 'none' }]);
  });

  it.each(PLAIN)('%s: tells nothing of what went wrong after the answer', async (key) => {
    const routes = changed(() => ({
      handler: (ctx: Ctx, input: unknown) => {
        ctx.wait(Promise.reject(quoting(input, ctx)));
        ctx.wait(Promise.reject(new TypeError(SENTINEL)));
        return Promise.resolve(Response.json({ ok: true }));
      },
    }));
    const request = await requestOf(key, 'accountFresh');
    const printed = await sendTo(request, routes);
    expect(printed.status).toBe(200);
    expectNone(printed.answer, [SENTINEL]);
    expectClean(printed, request.sent, routeOf(key), [
      { name: 'Error', code: 'unknown' },
      { name: 'TypeError', code: 'none' },
    ]);
  });

  it.each(['base64', 'read_short', 'pull_order'] as const satisfies readonly InternalCode[])(
    'shows the code %s, and nothing beside it',
    async (code) => {
      const routes = changed(() => ({
        handler: (_: Ctx, input: unknown) =>
          Promise.reject(
            Object.assign(new InternalError(code), { message: SENTINEL, cause: input, input }),
          ),
      }));
      const request = await requestOf('POST /api/sync, expense.put', 'accountFresh');
      const printed = await sendTo(request, routes);
      expectInternal(printed, request.sent);
      expectClean(printed, request.sent, 'POST /api/sync', [{ name: 'InternalError', code }]);
    },
  );
});

describe('the lines of a run of the jobs', () => {
  it('tell nothing of what a job threw, and neither does what is stored of it', async () => {
    const { g } = world.groups.own;
    const { account } = world.people.accountFresh;
    const payload = { text: SENTINEL, g };
    const thrown = `${SENTINEL} ${g} ${account}`;
    const jobs = jobsOf(
      fakeJob('sweep', () => Promise.reject(new Error(thrown))),
      fakeJob('fx', () => Promise.reject(Object.assign(new Error(thrown), { code: thrown }))),
      fakeJob('recur', () =>
        Promise.reject(Object.assign(new InternalError('base64'), { message: thrown })),
      ),
      // One that fails for the last time, whose last words fail as well.
      fakeJob('remind', () => Promise.reject(new Error(thrown)), {
        last: () => Promise.reject(new Error(thrown)),
      }),
    );
    await queue(
      { id: `sweep:${g}`, kind: 'sweep', group_id: g, payload },
      { id: `fx:${SENTINEL}`, kind: 'fx', payload },
      { id: `recur:${account}`, kind: 'recur', ref_id: account, payload },
      { id: `remind:${SENTINEL}`, kind: 'remind', payload, attempts: MAX_FAILURES - 1 },
    );
    overrideDeps({ clock: testClock(QUIET), log: consoleLogger });
    const { lines, all } = await whilePrinting(() =>
      runDispatcher(makeDeps(env as Env), QUIET, jobs),
    );

    const run = lines.filter((line) => line['t'] === 'cron');
    expect(run).toHaveLength(1);
    expect(run[0]?.['jobs']).toEqual(expect.arrayContaining(['sweep', 'fx', 'recur', 'remind']));
    const failures = lines.filter((line) => line['t'] !== 'cron');
    expect(new Set(failures.map((line) => JSON.stringify(line)))).toEqual(
      new Set([
        '{"rid":"","name":"JobError","code":"job_threw"}',
        '{"rid":"","name":"JobError","code":"base64"}',
      ]),
    );
    expectNone(all, [SENTINEL, ...secretsOf(world)]);

    const ours = (await rowsOf('jobs')).filter(({ kind }) => jobs.has(String(kind)));
    const errors = ours.map(({ kind, last_error }) => [kind, last_error]).sort();
    expect(errors).toEqual([
      ['fx', 'job_threw'],
      ['recur', 'base64'],
      ['remind', 'job_threw'],
      ['sweep', 'job_threw'],
    ]);
  });
});
