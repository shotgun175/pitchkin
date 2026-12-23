import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { version } from '../../../../package.json';
import { BUDGETS } from '../../src/budgets';
import { overrideDeps, type Deps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { dumpAll } from '../helpers/db';
import { memoryLogger } from '../helpers/fakes';
import { call } from '../helpers/request';

let log = memoryLogger();

/** Replaces some parts of the Worker beside the fixed time and the log. */
function given(partial: Partial<Deps> = {}): void {
  overrideDeps({ log, clock: testClock(TEST_EPOCH), ...partial });
}
beforeEach(async () => {
  log = memoryLogger();
  given();
  await env.LEDGER.prepare('DELETE FROM jobs').run();
});
afterEach(() => overrideDeps(null));

/** Adds a job due at a time. */
async function addJob(id: string, due: number, kind = 'sweep'): Promise<void> {
  await env.LEDGER.prepare(
    "INSERT INTO jobs (id, kind, due_at, group_id, created_at) VALUES (?1, ?3, ?2, 'SENTINEL', 0)",
  )
    .bind(id, due, kind)
    .run();
}

const QUIET = {
  ok: true,
  version,
  build: 'unset',
  schema_version: 1,
  env: 'ok',
  lag_s: 0,
  maintenance: false,
  alert_open: false,
};

describe('GET /api/health', () => {
  it('answers these fields and nothing else', async () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(await (await call('/api/health')).json()).toEqual(QUIET);
  });

  it('tells how late the oldest due job is, in whole seconds, and names no job', async () => {
    await addJob('SENTINEL-later', TEST_EPOCH + 1);
    expect(await (await call('/api/health')).json()).toEqual(QUIET);
    await addJob('SENTINEL-now', TEST_EPOCH);
    await addJob('SENTINEL-late', TEST_EPOCH - 61_999);
    await addJob('SENTINEL-less', TEST_EPOCH - 5_000);
    // Groups are erased one after the other, so many of them may wait for long.
    await addJob('SENTINEL-group', TEST_EPOCH - 9_000_000, 'purge_group');
    const text = await (await call('/api/health')).text();
    expect(JSON.parse(text)).toEqual({ ...QUIET, lag_s: 61 });
    expect(text).not.toContain('SENTINEL');
  });

  it('says so while frozen, and still answers', async () => {
    given({ env: { ...parseConfig(env), maintenance: true } });
    const response = await call('/api/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...QUIET, maintenance: true });
  });

  it('needs no cookie, writes nothing and stays in its budget with many jobs due', async () => {
    for (let i = 0; i < 40; i += 1) await addJob(`due-${i}`, TEST_EPOCH - i);
    await call('/api/health');
    const before = await dumpAll();
    await call('/api/health', { cookie: 'nonsense' });
    expect(await dumpAll()).toEqual(before);
    const line = log.requests[1];
    const budget = BUDGETS['GET /api/health#ok'];
    expect(line?.status).toBe(200);
    expect(line?.q).toBe(budget?.queries);
    expect(line?.rr).toBeLessThanOrEqual(budget?.read ?? 0);
    expect(line?.rw).toBe(0);
  });
});
