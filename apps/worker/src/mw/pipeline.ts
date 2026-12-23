import { parseWith, type Issue } from '@pitchkin/engine';
import { makeDeps, rememberWork, type Deps } from '../deps';
import { errorLine } from '../ports/logger';
import type { Ctx, RouteDef } from '../route';
import { checkType, parseJson, takeBody } from './body';
import { pinEnvironment } from './envpin';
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
  const expected = new URL(deps.env.appOrigin).host;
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

/** The steps before validation, in the order in which every request takes them. */
const STEPS: readonly ((run: Run) => void | Promise<void>)[] = [
  pinHost,
  checkFreeze,
  checkOrigin,
  readBody,
  preFilter,
  checkEnvironment,
];

/** The fields that hold a name a person typed. */
const NAME_FIELDS = new Set(['name', 'displayName']);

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

/** Takes a request through the steps and the handler. */
async function answer(run: Run): Promise<Response> {
  for (const step of STEPS) await step(run);
  return run.route.handler(run.ctx, inputOf(run));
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

/** Waits for the work that goes on after an answer, also for what that work adds. */
async function drain(waiting: Promise<void>[]): Promise<void> {
  while (waiting.length > 0) await Promise.all(waiting.splice(0));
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
  let code: string | null = null;
  try {
    const route = match(routes, req.method);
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
      kind: 'none',
      dev: null,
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
