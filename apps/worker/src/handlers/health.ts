import { HOT_STATEMENTS } from '@pitchkin/db';
import { version } from '../../../../package.json';
import { LAST_RUN, readRun } from '../jobs/last-run';
import { reply } from '../mw/problem';
import type { Ctx } from '../route';

const SCHEMA = 'schema_version';
const KEYS = JSON.stringify([SCHEMA, LAST_RUN]);

/**
 * Says whether the service works, for the check that runs outside it. It answers anyone, so it names no
 * job, no alert and no group, and reads two rows however much there is to do: what it tells of the jobs
 * is what the last run left. While the Worker is frozen nothing runs, and nothing is late.
 */
export async function health(ctx: Ctx): Promise<Response> {
  const { db, env } = ctx.deps;
  const rows = await db.all<{ key: string; value: string }>(HOT_STATEMENTS.metaRead, KEYS);
  const meta = new Map(rows.map(({ key, value }) => [key, value]));
  const { lag, open } = readRun(meta.get(LAST_RUN), ctx.now);
  return reply(ctx, {
    ok: true,
    version,
    build: env.build,
    schema_version: Number(meta.get(SCHEMA)),
    env: 'ok',
    lag_s: env.maintenance ? 0 : Math.floor(lag / 1_000),
    maintenance: env.maintenance,
    alert_open: open,
  });
}
