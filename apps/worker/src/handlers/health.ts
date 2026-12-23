import { HOT_STATEMENTS } from '@pitchkin/db';
import { version } from '../../../../package.json';
import { reply } from '../mw/problem';
import type { Ctx } from '../route';

/**
 * Says whether the service works, for the check that runs outside it. It answers anyone, so it names no
 * job, no alert and no group.
 */
export async function health(ctx: Ctx): Promise<Response> {
  const { db, env } = ctx.deps;
  const [schema, due, open] = await db.batch([
    { sql: HOT_STATEMENTS.metaRead, params: ['["schema_version"]'] },
    { sql: HOT_STATEMENTS.oldestDue, params: [ctx.now] },
    { sql: HOT_STATEMENTS.openAlert, params: [] },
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
    alert_open: open?.rows.length === 1,
  });
}
