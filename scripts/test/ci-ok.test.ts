import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { summarize } from '../ci-ok.mjs';

describe('summarize (spec 12.8, T1)', () => {
  it('passes the first push to main, where the pull-request-only jobs are skipped (Review Focus 3)', () => {
    const push = {
      changes: { result: 'success' },
      static: { result: 'success' },
      dco: { result: 'skipped' },
      'commit-lint': { result: 'skipped' },
      'pr-metadata': { result: 'skipped' },
      'dependency-review': { result: 'skipped' },
      engine: { result: 'success' },
      worker: { result: 'success' },
      compat: { result: 'success' },
      app: { result: 'success' },
      e2e: { result: 'success' },
      windows: { result: 'success' },
    };
    expect(summarize(push, 'push').ok).toBe(true);
  });

  it('fails on a failed or cancelled job, and when no job reported', () => {
    expect(
      summarize({ static: { result: 'failure' }, engine: { result: 'success' } }, 'push'),
    ).toEqual({
      ok: false,
      lines: ['static: failure', 'engine: success'],
    });
    expect(summarize({ e2e: { result: 'cancelled' } }, 'push').ok).toBe(false);
    expect(summarize({}, 'push')).toEqual({ ok: false, lines: ['no jobs were reported'] });
  });

  it('fails a job skipped for any reason but design, which is a pull-request-only job on another event', () => {
    const skipped = { result: 'skipped' };
    expect(summarize({ static: skipped }, 'push')).toEqual({
      ok: false,
      lines: ['static: skipped, and not by design'],
    });
    expect(summarize({ static: skipped }, 'pull_request').ok).toBe(false);
    for (const id of ['dco', 'commit-lint', 'pr-metadata', 'dependency-review']) {
      expect(summarize({ [id]: skipped }, 'pull_request').ok, id).toBe(false);
      expect(summarize({ [id]: skipped }, 'push').ok, id).toBe(true);
    }
  });

  it('fails closed when the event is missing', () => {
    const run = (event?: string): number | null => {
      const env = { ...process.env, NEEDS: JSON.stringify({ dco: { result: 'skipped' } }) };
      delete (env as NodeJS.ProcessEnv)['EVENT'];
      return spawnSync(process.execPath, ['scripts/ci-ok.mjs'], {
        env: event === undefined ? env : { ...env, EVENT: event },
      }).status;
    };
    expect(summarize({ dco: { result: 'skipped' } }, '').ok).toBe(false);
    expect(run()).toBe(1);
    expect(run('pull_request')).toBe(1);
    expect(run('push')).toBe(0);
  });
});
