import { afterEach, describe, expect, it, vi } from 'vitest';
import { DbError } from '../../src/db/errors';
import {
  consoleLogger,
  errorLine,
  type ErrorLine,
  type RequestLine,
  type RunLine,
} from '../../src/ports/logger';
import { InternalError } from '../../src/write/internal';
import { consoleLines } from '../helpers/fakes';

afterEach(() => vi.restoreAllMocks());

const REQUEST: RequestLine = {
  rid: '8f0c-IAD',
  route: '/api/groups/:group/history',
  method: 'GET',
  status: 200,
  code: null,
  q: 3,
  rr: 12,
  rw: 0,
  ext: 0,
  kind: 'guest',
  dev: '0a1b2c3d',
  cold: true,
  ms: 4,
  env: 'dev',
  build: 'unset',
};
const RUN: RunLine = {
  t: 'cron',
  jobs: ['alert', 'sweep:counters'],
  outcomes: ['done', 'again'],
  pushes: 2,
  q: 9,
  rr: 20,
  rw: 4,
  ext: 2,
  ms: 7,
  env: 'dev',
  build: 'unset',
};
const ERROR: ErrorLine = { rid: '8f0c-IAD', name: 'DbError', code: 'db_other' };
const EXTRA = { email: 'SENTINEL@example.com', message: 'SENTINEL', stack: 'SENTINEL' };

describe('consoleLogger', () => {
  it('prints one JSON line for each call, with every field of its type', () => {
    const lines = consoleLines();
    consoleLogger.request(REQUEST);
    consoleLogger.run(RUN);
    consoleLogger.error(ERROR);
    expect(lines.map((parts) => parts.length)).toEqual([1, 1, 1]);
    expect(lines.map(([text]) => JSON.parse(text as string) as unknown)).toEqual([
      REQUEST,
      RUN,
      ERROR,
    ]);
    for (const [text] of lines) expect(text).not.toContain('\n');
  });

  it('drops every field that is not in the type', () => {
    const lines = consoleLines();
    consoleLogger.request({ ...REQUEST, ...EXTRA } as RequestLine);
    consoleLogger.run({ ...RUN, ...EXTRA } as RunLine);
    consoleLogger.error({ ...ERROR, ...EXTRA } as ErrorLine);
    expect(lines).toHaveLength(3);
    expect(JSON.stringify(lines)).not.toMatch(/SENTINEL|email|message|stack/);
  });

  it('drops a value that is an object, whatever its field', () => {
    const lines = consoleLines();
    const hidden = { body: 'SENTINEL' };
    consoleLogger.request({ ...REQUEST, code: hidden, route: [hidden] } as unknown as RequestLine);
    consoleLogger.run({ ...RUN, jobs: [hidden, 'alert'] } as unknown as RunLine);
    expect(lines).toHaveLength(2);
    expect(JSON.stringify(lines)).not.toContain('SENTINEL');
    expect(JSON.stringify(lines)).toContain('alert');
  });
});

describe('errorLine', () => {
  it('gives the name and the code of an error, never its message', () => {
    const lines = consoleLines();
    const error = new SyntaxError('Unexpected token in "SENTINEL"');
    consoleLogger.error(errorLine('rid-1', error));
    consoleLogger.error(errorLine('rid-1', new DbError('limit', 'params')));
    expect(lines.map(([text]) => JSON.parse(text as string) as unknown)).toEqual([
      { rid: 'rid-1', name: 'SyntaxError', code: 'none' },
      { rid: 'rid-1', name: 'DbError', code: 'params' },
    ]);
  });

  it('gives a fixed word for a thrown value that is no error, and for a name or code of free text', () => {
    expect(errorLine('', 'SENTINEL')).toEqual({ rid: '', name: 'unknown', code: 'none' });
    expect(errorLine('', null)).toEqual({ rid: '', name: 'unknown', code: 'none' });
    const odd = Object.assign(new Error('x'), { name: 'a SENTINEL b', code: 'c/SENTINEL' });
    expect(errorLine('', odd)).toEqual({ rid: '', name: 'unknown', code: 'unknown' });
  });

  it('gives a code only when it is one of the known ones', () => {
    const codeOf = (code: unknown): string =>
      errorLine('', Object.assign(new Error('x'), { code })).code;
    for (const code of ['invalid', 'quota_exhausted', 'db_guard', 'query_budget', 'cap_not_listed'])
      expect(codeOf(code)).toBe(code);
    // The id of a seat is one plain word, and a DOMException's code is a number.
    for (const code of ['h6b0kx115w', '0199f2a0-0000-7000-8000-000000000001', 'toString', 11, null])
      expect(codeOf(code)).toBe('unknown');
  });

  it('shows the code of a fault that a write finds in itself', () => {
    const codes = [
      'stale_guard',
      'stale_unique',
      'unguarded_write',
      'state_misfit',
      'pull_order',
      'read_short',
    ] as const;
    for (const code of codes)
      expect(errorLine('', new InternalError(code))).toEqual({
        rid: '',
        name: 'InternalError',
        code,
      });
  });
});
