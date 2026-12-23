import { HOT_STATEMENTS } from '@pitchkin/db';
import { version } from '../../../../package.json';
import { reply } from '../mw/problem';
import type { Ctx } from '../route';

/** When the oldest due job was due: the first row of the index on due times. */
const OLDEST_DUE = 'SELECT due_at FROM jobs WHERE due_at <= ?1 ORDER BY due_at LIMIT 1';

/**
 * Says whether the service works, for the check that runs outside it. It answers anyone, so it names no
 * job, no alert and no group.
 */
export async function health(ctx: Ctx): Promise<Response> {
  const { db, env } = ctx.deps;
  const [schema, due] = await db.batch([
    { sql: HOT_STATEMENTS.metaRead, params: ['["schema_version"]'] },
    { sql: OLDEST_DUE, params: [ctx.now] },
  ]);
  const dueAt = due?.rows[0]?.['due_at'];
  return reply(ctx, {
    ok: true,
    version,
    build: env.build,
    schema_version: Number(schema?.rows[0]?.['value']),
    env: 'ok',
    lag_s: typeof dueAt === 'number' ? Math.floor((ctx.now - dueAt) / 1_000) : 0,
    maintenance: env.maintenance,
    // The jobs that raise alerts will tell.
    alert_open: false,
  });
}
