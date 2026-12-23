import { buildApp, lastCatch } from './app';
import { makeDeps, type Deps } from './deps';
import { consoleLogger, errorLine } from './ports/logger';
import { ROUTES } from './routes';

const app = buildApp(ROUTES);

/** Answers a request under /api. Nothing it throws reaches the runtime, which would log its message. */
async function fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  try {
    return await app.fetch(req, env, ctx);
  } catch (error) {
    return lastCatch(error, env);
  }
}

/** What a cron run does, in order; nothing yet. */
const CRON: readonly ((deps: Deps) => Promise<void>)[] = [];

/** The cron run. Nothing it throws reaches the runtime either. */
async function scheduled(_controller: ScheduledController, env: Env): Promise<void> {
  try {
    const deps = makeDeps(env);
    for (const work of CRON) await work(deps);
  } catch (error) {
    consoleLogger.error(errorLine('', error));
  }
}

/** The one Worker: requests under /api and the cron run each minute. */
export default { fetch, scheduled } satisfies ExportedHandler<Cloudflare.Env>;
