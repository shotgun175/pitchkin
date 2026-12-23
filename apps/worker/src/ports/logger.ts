/** The line of one request. A field that is not here is never printed. */
export type RequestLine = {
  /** The request's id. */
  rid: string;
  /** The route's template, never the path that was asked for: a path can hold a group id. */
  route: string;
  method: string;
  status: number;
  /** The error code, or null. */
  code: string | null;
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
export type ErrorLine = { rid: string; name: string; code: string };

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

/** A name or a code: one short word. No id is one, because ids have hyphens. */
const WORD = /^\w{1,60}$/;

/** A property of a thrown value when it is one short word, else the word given. */
function wordOf(error: unknown, key: 'name' | 'code', otherwise: string): string {
  if (!(error instanceof Error)) return otherwise;
  const value: unknown = (error as unknown as Record<string, unknown>)[key];
  return typeof value === 'string' && WORD.test(value) ? value : otherwise;
}

/** The line of anything that was thrown. */
export function errorLine(rid: string, error: unknown): ErrorLine {
  return { rid, name: wordOf(error, 'name', 'unknown'), code: wordOf(error, 'code', 'none') };
}
