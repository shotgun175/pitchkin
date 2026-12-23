import { HOT_STATEMENTS } from '@pitchkin/db';
import { parseWith, type ErrorCode, type Issue } from '@pitchkin/engine';
import { DAY_MS } from '../day';
import { hostOf } from '../env';
import { makeDeps, rememberWork, type Deps } from '../deps';
import { clearSessionCookie, SESSION_SECONDS, sessionCookie } from '../auth/cookies';
import { sha256 } from '../auth/keys';
import { readSession } from '../auth/session';
import { errorLine } from '../ports/logger';
import type { AuthLevel, Ctx, RouteDef } from '../route';
import { checkType, parseJson, takeBody } from './body';
import { isPinned, pinEnvironment } from './envpin';
import { flushUsage } from './usage';
import { readMemberships } from './member';
import { finished } from './headers';
import { fail, HttpError, problem, toHttpError } from './problem';

/** A request on its way through the steps. */
type Run = { ctx: Ctx; route: RouteDef; body: Uint8Array | null };

/** The one route that answers while the Worker is frozen. */
const HEALTH = '/api/health';
/** How long a phone waits before it asks a frozen Worker again, in seconds. */
const FROZEN_SECONDS = 300;
/** The window of the limit on anonymous requests, in seconds. */
const ANONYMOUS_SECONDS = 60;

/** Says whether a method only reads. */
const reads = (method: string): boolean => method === 'GET' || method === 'HEAD';

/** Refuses a request for another host, so no preview address reaches these databases. */
function pinHost({ ctx: { req, deps } }: Run): void {
  const expected = hostOf(deps.env);
  if (expected === null) fail('misconfigured');
  const named = req.headers.get('host') ?? expected;
  if (new URL(req.url).host !== expected || named !== expected) fail('misdirected');
}

/** Refuses everything but health while the database is worked on. */
function checkFreeze({ ctx: { deps }, route }: Run): void {
  if (deps.env.maintenance && route.path !== HEALTH)
    fail('maintenance', { retryAfter: FROZEN_SECONDS });
}

/** Refuses a request that another site made the browser send, and a body of the wrong type. */
function checkOrigin({ ctx, route }: Run): void {
  const { req, deps } = ctx;
  if (!reads(req.method)) {
    const origin = req.headers.get('origin');
    const own =
      origin === null
        ? req.headers.get('sec-fetch-site') === 'same-origin'
        : origin === deps.env.appOrigin;
    if (!own) {
      ctx.count('bad_origin');
      fail('bad_origin');
    }
  }
  checkType(req, route.body);
}

/** Reads the body, within the route's cap. */
async function readBody(run: Run): Promise<void> {
  run.body = await takeBody(run.ctx.req, run.route.body);
}

/** Limits what one address may send without a session. The address goes to the limiter only. */
async function preFilter({ ctx: { req, deps }, route }: Run): Promise<void> {
  if (route.prefilter === undefined) return;
  const ip = req.headers.get('cf-connecting-ip') ?? '';
  if (!(await deps.rate.allow(route.prefilter, ip)))
    fail('rate_limited', { retryAfter: ANONYMOUS_SECONDS });
}

/** Refuses to work with settings or a database of another environment. */
async function checkEnvironment({ ctx: { deps } }: Run): Promise<void> {
  if (!(await pinEnvironment(deps))) fail('misconfigured');
}

/** The levels of a route that needs an account. */
const ACCOUNT_LEVELS: ReadonlySet<AuthLevel> = new Set(['account', 'fresh', 'owner']);
/** How long a sign-in counts as fresh, in milliseconds. */
const FRESH_MS = 600_000;

/** Reads the session. Where the route needs one, a request without one ends here. */
async function checkSession({ ctx, route }: Run): Promise<void> {
  const check = await readSession(ctx);
  if (check.ok) {
    ctx.session = check.session;
    return;
  }
  if (route.auth === 'none') return;
  // Without a cookie, or with one that is not known, a sign-in may have finished meanwhile, and the
  // clearing cookie would delete its new one. A malformed one goes: nothing else would ever remove it.
  if (check.code !== 'none' && !('unknown' in check))
    ctx.setCookies.push(clearSessionCookie(ctx.deps.env));
  // Only the phone that was signed out from elsewhere wipes what it holds.
  if (check.code === 'device_revoked')
    fail('device_revoked', { headers: { 'Clear-Site-Data': '"cookies", "storage"' } });
  fail('signed_out');
}

/** Checks that the caller may use a route of this level. */
function checkLevel({ ctx: { session, now, req }, route }: Run): void {
  if (!ACCOUNT_LEVELS.has(route.auth)) return;
  const owner = route.auth === 'owner';
  // An owner route does not admit to anyone else that it exists.
  if (owner && session?.role !== 'owner') fail('not_found');
  if (session?.kind !== 'account') fail('forbidden');
  const fresh = session.authAt !== null && now - session.authAt <= FRESH_MS;
  if ((route.auth === 'fresh' || (owner && !reads(req.method))) && !fresh)
    fail('fresh_signin_required');
}

/** Checks that the caller is in the group of the path. Every reason why not has the same answer. */
async function checkMember({ ctx, route }: Run): Promise<void> {
  if (route.auth !== 'member') return;
  const [member] = await readMemberships(ctx, ctx.params['group'] ?? '');
  if (member === undefined) fail('not_found');
  ctx.member = member;
}

/** The steps before validation, in the order in which every request takes them. */
const STEPS: readonly ((run: Run) => void | Promise<void>)[] = [
  pinHost,
  checkFreeze,
  checkOrigin,
  readBody,
  preFilter,
  checkEnvironment,
  checkSession,
  checkLevel,
  checkMember,
];

/** The fields that hold a name a person typed. */
const NAME_FIELDS = new Set(['name', 'displayName', 'newSeatName']);

/** Says whether an issue is about a name, which the person can mend. */
function aboutName({ path, code }: Issue): boolean {
  return code === 'name_invalid' || NAME_FIELDS.has(path.split('.').at(-1) ?? '');
}

/** The input of the handler: the body or the query, checked by the route's schema. */
function inputOf({ ctx, route, body }: Run): unknown {
  let raw: unknown = body ?? undefined;
  if (body !== null && route.body?.type === 'json') raw = parseJson(body);
  if (route.schema === null) return raw;
  if (body === null) raw = Object.fromEntries(new URL(ctx.req.url).searchParams);
  const result = parseWith(route.schema(), raw);
  if (result.ok) return result.value;
  const { issues } = result;
  if (issues.some(aboutName)) fail('name_invalid', { details: { reason: 'invalid', issues } });
  return fail('invalid', { details: { issues } });
}

/**
 * Keeps a device that is in use signed in: once a day at most, its session starts its 90 days again. A
 * handler that made, changed or ended the session has said so in its cookies, and that stands. The
 * cookie goes out only when the row changed, so a late answer never brings back a secret that another
 * request replaced. A failure is logged and costs the cookie alone: the handler has done its work.
 */
async function slide({ session, now, deps, setCookies, wait }: Ctx): Promise<void> {
  if (session === null || setCookies.length > 0 || now - session.lastSeenAt <= DAY_MS) return;
  const { deviceId, cookieValue } = session;
  const [, secret = ''] = cookieValue.split('.');
  const expiresAt = now + SESSION_SECONDS * 1_000;
  const hash = await sha256(secret);
  const work = deps.db.run(HOT_STATEMENTS.slide, deviceId, now, expiresAt, hash);
  wait(work);
  const changes = await work.then(
    (result) => result.changes,
    () => 0,
  );
  if (changes > 0) setCookies.push(sessionCookie(deps.env, deviceId, secret));
}

/** Takes a request through the steps and the handler. */
async function answer(run: Run): Promise<Response> {
  for (const step of STEPS) await step(run);
  const response = await run.route.handler(run.ctx, inputOf(run));
  if (run.route.auth !== 'none') await slide(run.ctx);
  return response;
}

/** The routes of one path, or null when no route has the path. */
export type PathRoutes = readonly RouteDef[] | null;

/** Finds the route of a method; a wrong method says which ones there are. */
function match(routes: PathRoutes, method: string): RouteDef {
  if (routes === null) fail('not_found');
  const route = routes.find((each) => each.method === (method === 'HEAD' ? 'GET' : method));
  if (route !== undefined) return route;
  const allowed = routes.flatMap((each) => (each.method === 'GET' ? ['GET', 'HEAD'] : each.method));
  throw new HttpError(null, { headers: { Allow: allowed.join(', ') } });
}

/** Whether this isolate has not answered yet. */
let cold = true;

/** The id Cloudflare gave the request; it goes into answers and logs, so nothing else passes for one. */
function requestId(req: Request): string {
  const ray = req.headers.get('cf-ray') ?? '';
  return /^[\w-]{1,40}$/.test(ray) ? ray : '';
}

/** What the log calls a device: enough to follow it through a day, and no use to find its row. */
async function logName(deviceId: string): Promise<string> {
  const hash = await sha256(deviceId);
  return Array.from(hash.subarray(0, 4), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Waits for the work that goes on after an answer, also for what that work adds. */
async function drain(waiting: Promise<void>[]): Promise<void> {
  while (waiting.length > 0) await Promise.all(waiting.splice(0));
}

/**
 * Adds a request to the counts of the day, and writes them when it is time: only to the database of
 * this environment, and never while that is being worked on.
 */
async function account({ deps, now, wait }: Ctx, waiting: Promise<void>[]): Promise<void> {
  const { db, usage, env } = deps;
  let counted = { queries: 0, rowsRead: 0, rowsWritten: 0 };
  const countQueries = (): void => {
    const { queries, rowsRead, rowsWritten } = db.usage;
    usage.add('d1_queries', queries - counted.queries);
    usage.add('d1_rows_read', rowsRead - counted.rowsRead);
    usage.add('d1_rows_written', rowsWritten - counted.rowsWritten);
    counted = { queries, rowsRead, rowsWritten };
  };
  usage.add('requests', 1);
  countQueries();
  if (env.maintenance || !isPinned(env) || !usage.flushDue(now)) return;
  wait(flushUsage(deps, now));
  await drain(waiting);
  countQueries();
}

/** What the runtime gives a request to go on after its answer. */
type Background = { waitUntil(work: Promise<unknown>): void };

/** Answers one request: the match, the steps, the handler, the headers, and one line in the log. */
export async function handle(
  routes: PathRoutes,
  req: Request,
  params: Record<string, string>,
  env: Env,
  background: Background,
): Promise<Response> {
  const deps: Deps = makeDeps(env);
  const now = deps.clock.now();
  const rid = requestId(req);
  const wasCold = cold;
  cold = false;
  const waiting: Promise<void>[] = [];
  const ctx: Ctx = {
    req,
    params,
    deps,
    now,
    session: null,
    member: null,
    limits: [],
    setCookies: [],
    wait: (work) => {
      waiting.push(
        work.then(
          () => undefined,
          (error: unknown) => deps.log.error(errorLine(rid, error)),
        ),
      );
    },
    count: (metric, n = 1) => deps.usage.add(metric, n),
  };

  let response: Response;
  let code: ErrorCode | null = null;
  try {
    const route = match(routes, req.method);
    ctx.limits = route.limits;
    response = finished(await answer({ ctx, route, body: null }), 'json', ctx.setCookies);
  } catch (error) {
    const failure = toHttpError(error, rid, now);
    if (failure !== error) deps.log.error(errorLine(rid, error));
    code = failure.code;
    response = finished(problem(deps.env.appOrigin, failure), 'problem', ctx.setCookies);
  }

  const { status } = response;
  const ms = deps.clock.now() - now;
  const finish = async (): Promise<void> => {
    await drain(waiting);
    await account(ctx, waiting);
    const { queries, rowsRead, rowsWritten } = deps.db.usage;
    deps.log.request({
      rid,
      route: routes?.[0]?.path ?? 'unmatched',
      method: req.method,
      status,
      code,
      q: queries,
      rr: rowsRead,
      rw: rowsWritten,
      ext: 0,
      kind: ctx.session?.kind ?? 'none',
      dev: ctx.session === null ? null : await logName(ctx.session.deviceId),
      cold: wasCold,
      ms,
      env: deps.env.environment,
      build: deps.env.build,
    });
  };
  const work = finish();
  rememberWork(work);
  background.waitUntil(work);
  return response;
}

/** The answer to a failure of the pipeline itself. */
export function lastAnswer(origin: string): Response {
  const failure = new HttpError('internal', { details: { rid: '' } });
  return finished(problem(origin, failure), 'problem', []);
}
