import { ERROR_STATUS, type ErrorCode } from '@pitchkin/engine';

/** What the Worker itself calls a failure that no answer names. */
const INTERNAL_CODES = [
  'db_guard',
  'db_unique',
  'db_quota',
  'db_limit',
  'db_other',
  'query_budget',
  'params',
  'statement',
  'value',
  'cap_not_listed',
  /** A route of the owner ran a statement that it does not name. */
  'owner_statement',
  /** A write was refused twice by a guard: others changed the group again and again. */
  'stale_guard',
  /** A write was refused twice by a key that exists, which no change of others explains for long. */
  'stale_unique',
  /** A write touched a group without a guard. */
  'unguarded_write',
  /** The Worker made a state that does not fit its op. */
  'state_misfit',
  /** The ops of a pull did not follow one another. */
  'pull_order',
  /** A stored part of a receipt is not base64. */
  'base64',
  /** Planning asked twice for a part of a group that reading had given it. */
  'read_short',
  /** A sign-in was refused twice: others changed the account again and again. */
  'stale_account',
  /** What went wrong at Google, by its known error codes or by the kind of its answer. */
  'google_quota',
  'google_reset_limit',
  'google_too_many',
  'google_key_invalid',
  'google_referrer_blocked',
  'google_service_blocked',
  'google_refused',
  'google_busy',
  'google_down',
  'google_answer',
  'google_unreachable',
  /** The list of breached passwords could not be had. */
  'pwned_failed',
  /** The key that signs push messages cannot be used. */
  'vapid_key',
  /** A push message is longer than what every one of them is padded to. */
  'payload_too_large',
  /** A job threw something that has no code of its own. */
  'job_threw',
  /** A job has a kind that no part of the Worker runs. */
  'kind_unknown',
  /** The payload of a job is not one of its kind. */
  'job_payload',
  /** A push service refused a message for what it was. */
  'push_refused',
  /** A push service refused a message for who signed it. */
  'push_auth',
  /** A message was given up after the last try to reach its push service. */
  'push_lost',
  /** Cloudflare's own numbers could not be had. */
  'analytics_failed',
  /** The parts of a file are in a receipt database that the Worker does not have. */
  'blob_store_missing',
  /** The rows of an unused group kept it from being put away, and it was left out until the next week. */
  'dormant_skipped',
  /** The balances of a group are not what its log says; one line for each such group. */
  'refold_mismatch',
] as const;

/** A code of the Worker's own. A new one must be added here, or the log shows it as unknown. */
export type InternalCode = (typeof INTERNAL_CODES)[number];

/** A code the log can show: one of a fixed list, or a word for none and for any other. */
export type LogCode = ErrorCode | InternalCode | 'none' | 'unknown';

/** Every code there is. */
const CODES: ReadonlySet<unknown> = new Set([...Object.keys(ERROR_STATUS), ...INTERNAL_CODES]);

/** The line of one request. A field that is not here is never printed. */
export type RequestLine = {
  /** The request's id. */
  rid: string;
  /** The route's template, never the path that was asked for: a path can hold a group id. */
  route: string;
  method: string;
  status: number;
  /** The error code, or null. */
  code: ErrorCode | null;
  /** Queries, rows read, rows written and calls to other services. */
  q: number;
  rr: number;
  rw: number;
  ext: number;
  kind: 'account' | 'guest' | 'none';
  /** The first 8 hex characters of a hash of the device id, or null. */
  dev: string | null;
  /** Whether this is the first request of its isolate. */
  cold: boolean;
  ms: number;
  env: string;
  build: string;
};

/** The line of one dispatcher run: the kinds of the jobs it ran and what became of each. */
export type RunLine = {
  t: 'cron';
  jobs: readonly string[];
  outcomes: readonly string[];
  pushes: number;
  q: number;
  rr: number;
  rw: number;
  ext: number;
  ms: number;
  env: string;
  build: string;
};

/** The line of a failure: its name and its stable code, never its message, which can quote the input. */
export type ErrorLine = { rid: string; name: string; code: LogCode };

/** Where the Worker writes its log. */
export interface Logger {
  request(line: RequestLine): void;
  run(line: RunLine): void;
  error(line: ErrorLine): void;
}

/** The fields of each line, checked against its type, so that neither can gain one alone. */
const FIELDS = {
  request: {
    rid: 1,
    route: 1,
    method: 1,
    status: 1,
    code: 1,
    q: 1,
    rr: 1,
    rw: 1,
    ext: 1,
    kind: 1,
    dev: 1,
    cold: 1,
    ms: 1,
    env: 1,
    build: 1,
  } satisfies Record<keyof RequestLine, 1>,
  run: {
    t: 1,
    jobs: 1,
    outcomes: 1,
    pushes: 1,
    q: 1,
    rr: 1,
    rw: 1,
    ext: 1,
    ms: 1,
    env: 1,
    build: 1,
  } satisfies Record<keyof RunLine, 1>,
  error: { rid: 1, name: 1, code: 1 } satisfies Record<keyof ErrorLine, 1>,
};

/** Says whether a value is a text, a number, true, false or null. */
function isPlain(value: unknown): boolean {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

/** The JSON of a line: its own fields only, and of those only plain values and lists of them. */
function lineOf(kind: keyof typeof FIELDS, line: object): string {
  const shown = Object.entries(line)
    .filter(([key]) => Object.hasOwn(FIELDS[kind], key))
    .map(([key, value]: [string, unknown]) => [
      key,
      Array.isArray(value) ? value.filter(isPlain) : value,
    ])
    .filter(([, value]) => Array.isArray(value) || isPlain(value));
  return JSON.stringify(Object.fromEntries(shown));
}

/** Writes each line to the console, from which Cloudflare takes it. */
export const consoleLogger: Logger = {
  request: (line) => console.log(lineOf('request', line)),
  run: (line) => console.log(lineOf('run', line)),
  error: (line) => console.log(lineOf('error', line)),
};

/** The code of an error when it is one of the list: whatever else is there may be of the input. */
function codeOf(error: Error): LogCode {
  if (!('code' in error)) return 'none';
  return CODES.has(error.code) ? (error.code as LogCode) : 'unknown';
}

/** The line of anything that was thrown. A name is one short word, and comes from the error's class. */
export function errorLine(rid: string, error: unknown): ErrorLine {
  if (!(error instanceof Error)) return { rid, name: 'unknown', code: 'none' };
  return { rid, name: /^\w{1,60}$/.test(error.name) ? error.name : 'unknown', code: codeOf(error) };
}
