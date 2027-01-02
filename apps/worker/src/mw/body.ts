import type { Issue } from '@pitchkin/engine';
import type { RouteDef } from '../route';
import { trimOws } from './ows';
import { fail } from './problem';

/** The type a body must have. */
const MIME = { json: 'application/json', octet: 'application/octet-stream' };

/** Refuses a request with 400 and what is wrong with it. */
function invalid(path: string, code: Issue['code']): never {
  const issues: Issue[] = [{ path, code }];
  return fail('invalid', { details: { issues } });
}

/**
 * Refuses a body of another type than the route takes. A form of another site can send neither type
 * without asking first, and the answer to that is always no.
 */
export function checkType(req: Request, body: RouteDef['body']): void {
  if (body === null) return;
  const [type = ''] = (req.headers.get('content-type') ?? '').split(';');
  if (trimOws(type).toLowerCase() !== MIME[body.type]) fail('bad_type');
}

/** Reads a body of exactly length bytes, and no further than that. */
async function read(req: Request, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let at = 0;
  if (req.body !== null) {
    const reader = (req.body as ReadableStream<Uint8Array>).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.byteLength > length) {
        await reader.cancel();
        fail('too_large');
      }
      bytes.set(value, at);
      at += value.byteLength;
    }
  }
  if (at < length) invalid('content-length', 'invalid');
  return bytes;
}

/** Reads the body of a route that takes one, never past its cap; null for a route that takes none. */
export async function takeBody(req: Request, body: RouteDef['body']): Promise<Uint8Array | null> {
  const length = req.headers.get('content-length');
  if (body === null) {
    if (length !== null && !/^0+$/.test(length)) fail('too_large');
    return null;
  }
  if (length === null) invalid('content-length', 'missing');
  // A safe integer of 15 digits: longer texts are no length anyone sends.
  if (!/^\d{1,15}$/.test(length)) invalid('content-length', 'invalid');
  const bytes = Number.parseInt(length, 10);
  if (bytes > body.cap) fail('too_large');
  return read(req, bytes);
}

/** Parses a JSON body. Bytes that are no UTF-8 are refused, not stored as replacement characters. */
export function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes),
    ) as unknown;
  } catch {
    // The error quotes the body, so it goes no further.
    return invalid('body', 'invalid');
  }
}
