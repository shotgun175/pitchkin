import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { buildApp } from '../../src/app';
import { settled } from '../../src/deps';
import type { RouteDef } from '../../src/route';

/** The origin the test environment answers at. */
export const ORIGIN = 'http://localhost:5173';

/** What a test sends besides the path. A null header is left out, also one the helper would set. */
export type CallOptions = {
  method?: string;
  /** Bytes or text go as they are; anything else goes as JSON. */
  body?: unknown;
  /** The value of the session cookie. */
  cookie?: string | undefined;
  headers?: Record<string, string | null>;
};

/** The bytes of a body, or null. */
function bytesOf(body: unknown): Uint8Array<ArrayBuffer> | null {
  if (body === undefined || body === null) return null;
  if (body instanceof Uint8Array) return new Uint8Array(body);
  return new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body));
}

/** A request as a phone's browser sends it: same origin, with its host, type and length. */
export function requestTo(path: string, options: CallOptions = {}): Request {
  const { method = 'GET', cookie } = options;
  const body = bytesOf(options.body);
  const reads = method === 'GET' || method === 'HEAD';
  const headers: Record<string, string | null> = {
    host: new URL(ORIGIN).host,
    origin: reads ? null : ORIGIN,
    'sec-fetch-site': 'same-origin',
    'content-type': body === null ? null : 'application/json',
    'content-length': reads ? null : String(body?.byteLength ?? 0),
    cookie: cookie === undefined ? null : `pk_s=${cookie}`,
    ...options.headers,
  };
  const sent = Object.entries(headers).filter(
    (entry): entry is [string, string] => entry[1] !== null,
  );
  return new Request(new URL(path, ORIGIN), { method, headers: sent, body });
}

/** Sends a request to the Worker and waits for what it does after its answer. */
export async function call(path: string, options: CallOptions = {}): Promise<Response> {
  const response = await exports.default.fetch(requestTo(path, options));
  await settled();
  return response;
}

/** Sends a request to a Worker of other routes, made for one test. */
export async function callRoutes(
  routes: readonly RouteDef[],
  path: string,
  options: CallOptions | Request = {},
): Promise<Response> {
  const context = createExecutionContext();
  const request = options instanceof Request ? options : requestTo(path, options);
  const response = await buildApp(routes).fetch(request, env, context);
  await waitOnExecutionContext(context);
  return response;
}

/** The status and the code of an answer, and its details when it has some. */
export async function problemOf(response: Response): Promise<unknown[]> {
  const body = (await response.json()) as { code?: string; details?: unknown };
  return [
    response.status,
    body.code ?? null,
    ...(body.details === undefined ? [] : [body.details]),
  ];
}
