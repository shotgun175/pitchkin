import type { SyncReply } from '@pitchkin/engine';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { expect } from 'vitest';
import type { Config } from '../../src/env';
import type { Logger } from '../../src/ports/logger';
import { fakeRateLimit, keepingUsage, memoryLogger } from '../helpers/fakes';
import { fakeSender } from '../helpers/push';
import { call } from '../helpers/request';
import { fakePasswords, fakePwned, withTokens } from '../helpers/tokens';
import type { Sent, SetCookie } from './requests';
import { PASSWORD_AT } from './world';

/** An answer, read. */
export type Answer = {
  status: number;
  text: string;
  headers: Headers;
  body: Record<string, unknown>;
};

/** Puts in the parts of the requests that follow, all of them here and none outside. */
export const prepare = (passwordAt = PASSWORD_AT, log: Logger = memoryLogger()): Config =>
  withTokens({
    ...{ log, clock: testClock(TEST_EPOCH), usage: keepingUsage() },
    ...{ rate: fakeRateLimit(true), push: fakeSender(), pwned: fakePwned('00000:1') },
    passwords: fakePasswords(passwordAt),
  });

/** Sends a request with the cookie of a session, or without one. */
export async function send(sent: Sent, cookie: string | undefined): Promise<Answer> {
  prepare(sent.passwordAt);
  const cookies = [cookie === undefined ? [] : `pk_s=${cookie}`, sent.ceremony ?? []].flat();
  const response = await call(sent.path, {
    method: sent.method,
    body: sent.body,
    headers: { cookie: cookies.length === 0 ? null : cookies.join('; ') },
  });
  const text = await response.text();
  const body = JSON.parse(text) as Record<string, unknown>;
  return { status: response.status, text, headers: response.headers, body };
}

/** The results of the ops of an answer. */
export const resultsOf = ({ body }: Answer): SyncReply['results'] =>
  (body as Partial<SyncReply>).results ?? [];

/** What an answer is, as the matrix says it. */
export function outcomeOf(answer: Answer): string {
  if (answer.status !== 200) return `${answer.status} ${String(answer.body['code'])}`;
  const refused = resultsOf(answer).flatMap((result) =>
    result.status === 200 ? [] : [`result ${result.status} ${result.code}`],
  );
  return refused.length === 0 ? 'ok' : refused.join(', ');
}

/** The reason of a refusal that has one. */
export function reasonOf(answer: Answer): unknown {
  if (answer.status !== 200)
    return (answer.body['details'] as { reason?: unknown } | undefined)?.reason;
  return (resultsOf(answer)[0] as { reason?: unknown } | undefined)?.reason;
}

/** The kinds of cookies that an answer sets, and the value of a new session. Each has every attribute. */
export function cookiesOf({ headers }: Answer): { names: SetCookie[]; session: string | null } {
  let session: string | null = null;
  const names = headers.getSetCookie().map((cookie): SetCookie => {
    const [, name, value = '', age] =
      /^(pk_s|pk_c)=([^;]*); Path=\/; Max-Age=(\d+); HttpOnly; SameSite=Strict$/.exec(cookie) ?? [];
    expect(name, 'a cookie with every attribute').toBeDefined();
    expect(value === '', 'only a cookie that is taken away has no value').toBe(age === '0');
    if (name === 'pk_c') return value === '' ? 'no ceremony' : 'ceremony';
    if (value !== '') session = value;
    return value === '' ? 'no session' : 'session';
  });
  return { names: names.sort(), session };
}
