import { isObject } from '@pitchkin/engine';
import type { Reply, Transport } from './ports';

/** What the transport uses of an answer to a fetch. */
type FetchAnswer = {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
};

/** The part of `fetch` the transport uses, so that this folder needs none of the DOM's types. */
export type FetchFn = (
  url: string,
  init: {
    method: string;
    credentials: 'same-origin';
    cache: 'no-store';
    redirect: 'error';
    headers: Record<string, string>;
    body?: string;
  },
) => Promise<FetchAnswer>;

/** Reads a text as JSON; undefined when it is none, which no JSON text gives. */
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The seconds to wait before asking again, from the body or else the header. */
function waitOf(body: Record<string, unknown>, header: string | null): number | null {
  const value = body['retry_after'];
  if (typeof value === 'number' && value >= 0) return value;
  return header !== null && /^\d{1,9}$/.test(header) ? Number.parseInt(header, 10) : null;
}

/** Reads an answer. One that was cut short, or a page that stands in for ours, counts as no network. */
async function read(answer: FetchAnswer): Promise<Reply> {
  const { status, headers } = answer;
  const type = headers.get('Content-Type') ?? '';
  const isProblem = type.startsWith('application/problem+json');
  const ok = status >= 200 && status < 300;
  if (!ok && !isProblem) return { kind: 'blocked', status };
  const body = type.startsWith('application/') ? parse(await answer.text()) : undefined;
  if (body === undefined) return { kind: 'offline' };
  if (ok) return { kind: 'ok', body };
  const problem = isObject(body) ? body : {};
  const { code, details } = problem;
  return {
    kind: 'problem',
    status,
    code: typeof code === 'string' ? code : 'unknown',
    retryAfter: waitOf(problem, headers.get('Retry-After')),
    ...(details === undefined ? {} : { details }),
  };
}

/**
 * The requests that may be sent twice, because they use nothing up. The first one may have done its work
 * before its answer was lost, so a recovery code, an invite or the challenge of a passkey is never sent
 * again: the second answer would say that it is no good, and hide that it worked.
 */
const REPEATABLE: ReadonlySet<string> = new Set([
  '/api/auth/signin',
  '/api/auth/passkey/options',
  '/api/auth/reset',
]);

/** Says whether a request is worth repeating at once: the first sign-in of a new isolate may be stopped. */
const isColdStart = (path: string, reply: Reply): boolean =>
  REPEATABLE.has(path) &&
  reply.kind === 'blocked' &&
  (reply.status === 500 || reply.status === 503);

/**
 * Sends requests over HTTP to an origin, '' being the page's own. It sets no time limit, because this
 * folder has no timers: whoever wants one gives a fetch that has it.
 */
export function httpTransport(fetchFn: FetchFn, base: string): Transport {
  const once = async (method: string, path: string, body: unknown): Promise<Reply> => {
    const json = body === undefined ? {} : { body: JSON.stringify(body) };
    try {
      return await read(
        await fetchFn(`${base}${path}`, {
          method,
          credentials: 'same-origin',
          cache: 'no-store',
          // Nothing of ours moves, so whoever sends the phone elsewhere does not get what it sends.
          redirect: 'error',
          headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
          ...json,
        }),
      );
    } catch {
      return { kind: 'offline' };
    }
  };
  return {
    async send({ method, path, body }) {
      const reply = await once(method, path, body);
      return isColdStart(path, reply) ? once(method, path, body) : reply;
    },
  };
}
