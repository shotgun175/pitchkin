import { ERROR_STATUS, type ErrorCode } from '@pitchkin/engine';
import { DbError } from '../db/errors';
import { nextUtcDay } from '../day';
import type { Ctx } from '../route';

/** What an error can carry beside its code; retryAfter is in seconds. */
export type ProblemExtra = {
  details?: unknown;
  retryAfter?: number;
  headers?: Record<string, string>;
};

/** An error that is an answer: a handler or a step throws it, and the pipeline sends it. */
export class HttpError extends Error {
  readonly status: number;
  /** Null only for a wrong method, which has no code. */
  readonly code: ErrorCode | null;
  readonly extra: ProblemExtra;

  /** Creates the answer for one code. */
  constructor(code: ErrorCode | null, extra: ProblemExtra = {}) {
    super(code ?? 'method');
    this.name = 'HttpError';
    this.status = code === null ? 405 : ERROR_STATUS[code];
    this.code = code;
    this.extra = extra;
  }
}

/** Ends the request with an error. */
export function fail(code: ErrorCode, extra?: ProblemExtra): never {
  throw new HttpError(code, extra);
}

/** Answers with JSON. The pipeline adds the headers and ctx's cookies. */
export function reply(
  _ctx: Ctx,
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), { status: 200, ...init });
}

/** The title of each error, for whoever reads the API; the app shows its own words for the code. */
const TITLES: Record<ErrorCode, string> = {
  invalid: 'Invalid request',
  signed_out: 'Signed out',
  device_revoked: 'Device signed out',
  token_invalid: 'Sign-in token not accepted',
  passkey_invalid: 'Passkey not accepted',
  code_invalid: 'Recovery code not accepted',
  challenge_invalid: 'Passkey challenge not accepted',
  bad_origin: 'Origin not allowed',
  forbidden: 'Not allowed',
  fresh_signin_required: 'Fresh sign-in required',
  no_account: 'No account for this sign-in',
  account_deactivated: 'Account deactivated',
  not_found: 'Not found',
  invite_invalid: 'Invite not valid',
  conflict: 'Changed since',
  busy: 'Busy',
  already_signed_in: 'Already signed in',
  too_large: 'Body too large',
  too_heavy: 'Too much work in one request',
  bad_type: 'Content type not supported',
  misdirected: 'Wrong host',
  rejected: 'Not possible',
  name_invalid: 'Name not valid',
  rate_limited: 'Too many requests',
  daily_cap: 'Daily limit reached',
  group_daily_cap: 'Daily limit of the group reached',
  reset_busy: 'No more reset emails today',
  internal: 'Internal error',
  maintenance: 'Down for maintenance',
  misconfigured: 'Not set up',
  upstream_unavailable: 'Sign-in service unavailable',
  quota_exhausted: 'Daily database limit reached',
};

/** Turns whatever was thrown into an answer; anything unexpected says only which request it was. */
export function toHttpError(error: unknown, rid: string, now: number): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof DbError && error.kind === 'quota')
    return new HttpError('quota_exhausted', {
      retryAfter: Math.ceil((nextUtcDay(now) - now) / 1_000),
    });
  return new HttpError('internal', { details: { rid } });
}

/** The answer an error is sent as: problem details with a stable code, never a value that was sent. */
export function problem(origin: string, { status, code, extra }: HttpError): Response {
  const { details, retryAfter, headers } = extra;
  const body =
    code === null
      ? { type: 'about:blank', title: 'Method not allowed', status }
      : {
          type: `${origin}/errors/${code}`,
          title: TITLES[code],
          status,
          code,
          ...(retryAfter === undefined ? {} : { retry_after: retryAfter }),
          ...(details === undefined ? {} : { details }),
        };
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      ...(retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) }),
    },
  });
}
