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
    expect(summarize(push).ok).toBe(true);
  });

  it('fails on a failed or cancelled job, and when no job reported', () => {
    expect(summarize({ static: { result: 'failure' }, engine: { result: 'success' } })).toEqual({
      ok: false,
      lines: ['static: failure', 'engine: success'],
    });
    expect(summarize({ e2e: { result: 'cancelled' } }).ok).toBe(false);
    expect(summarize({})).toEqual({ ok: false, lines: ['no jobs were reported'] });
  });
});
