import { Hono, type Context } from 'hono';
import { handle, lastAnswer, type PathRoutes } from './mw/pipeline';
import { consoleLogger, errorLine } from './ports/logger';
import type { RouteDef } from './route';

type Bindings = { Bindings: Env };

/** Builds the API from a table of routes. Hono only matches paths; the pipeline does the rest. */
export function buildApp(routes: readonly RouteDef[]): Hono<Bindings> {
  const app = new Hono<Bindings>();
  const answer = (c: Context<Bindings>, found: PathRoutes): Promise<Response> =>
    handle(found, c.req.raw, c.req.param(), c.env, c.executionCtx);
  // One entry for each path, whatever the method, so that a wrong method is told apart from a wrong path.
  for (const path of new Set(routes.map((route) => route.path))) {
    const found = routes.filter((route) => route.path === path);
    app.all(path, (c) => answer(c, found));
  }
  app.notFound((c) => answer(c, null));
  app.onError((error, c) => lastCatch(error, c.env));
  return app;
}

/** Answers and logs what the pipeline could not, by name and code only. */
export function lastCatch(error: unknown, env: Env): Response {
  consoleLogger.error(errorLine('', error));
  return lastAnswer(env.APP_ORIGIN);
}
