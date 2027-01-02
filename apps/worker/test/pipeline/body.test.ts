import { beforeEach, describe, expect, it } from 'vitest';
import { callRoutes, ORIGIN, problemOf, requestTo } from '../helpers/request';
import { PROBES, seen } from '../helpers/routes';

const RAW = '/api/probe/raw';

/** JSON text of exactly n bytes. */
const jsonOf = (n: number): string => `"${'x'.repeat(n - 2)}"`;

beforeEach(() => {
  seen.inputs.length = 0;
});

/** A body that says how often it was read. */
function streamed(chunks: number, size: number): { body: ReadableStream; reads: () => number } {
  let reads = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        reads += 1;
        if (reads > chunks) controller.close();
        else controller.enqueue(new Uint8Array(size).fill(0x20));
      },
    },
    { highWaterMark: 0 },
  );
  return { body, reads: () => reads };
}

/** Sends a stream under a length of our choice. */
async function sendStream(body: ReadableStream, length: string, path = RAW): Promise<unknown[]> {
  const { headers } = requestTo(path, { method: 'POST', body: '1' });
  const sent = new Headers(headers);
  sent.set('content-length', length);
  const request = new Request(new URL(path, ORIGIN), { method: 'POST', headers: sent, body });
  return problemOf(await callRoutes(PROBES, path, request));
}

describe('the body rules', () => {
  it('takes 16,384 bytes and refuses 16,385', async () => {
    const at = await callRoutes(PROBES, RAW, { method: 'POST', body: jsonOf(16_384) });
    expect(at.status).toBe(200);
    expect(seen.inputs).toHaveLength(1);
    const over = await callRoutes(PROBES, RAW, { method: 'POST', body: jsonOf(16_385) });
    expect(await problemOf(over)).toEqual([413, 'too_large']);
    expect(seen.inputs).toHaveLength(1);
  });

  it('refuses a body over the cap without reading it', async () => {
    const { body, reads } = streamed(5, 10_000);
    expect(await sendStream(body, '16385')).toEqual([413, 'too_large']);
    expect(reads()).toBe(0);
  });

  it('takes 524,288 bytes where the route says so, and refuses one more', async () => {
    const path = '/api/probe/large';
    const at = await callRoutes(PROBES, path, { method: 'POST', body: jsonOf(524_288) });
    expect(at.status).toBe(200);
    const over = await callRoutes(PROBES, path, { method: 'POST', body: jsonOf(524_289) });
    expect(over.status).toBe(413);
  });

  it.each([null, '', '-1', '1.5', '1e3', '+5', '0x10', '5, 5', '99999999999999999999'])(
    'refuses the content length %s',
    async (length) => {
      const options = { method: 'POST', body: '"abc"', headers: { 'content-length': length } };
      const [status, code, details] = await problemOf(await callRoutes(PROBES, RAW, options));
      expect([status, code]).toEqual([400, 'invalid']);
      expect(details).toMatchObject({ issues: [{ path: 'content-length' }] });
      expect(seen.inputs).toEqual([]);
    },
  );

  it('stops reading a body that is longer than its header says', async () => {
    const { body, reads } = streamed(50, 1_000);
    expect(await sendStream(body, '1500')).toEqual([413, 'too_large']);
    // Two chunks pass 1,500 bytes; the other 48 are never asked for.
    expect(reads()).toBeLessThanOrEqual(3);
    expect(seen.inputs).toEqual([]);
  });

  it('refuses a body that is shorter than its header says', async () => {
    const { body } = streamed(1, 1_000);
    expect(await sendStream(body, '1500')).toEqual([
      400,
      'invalid',
      { issues: [{ path: 'content-length', code: 'invalid' }] },
    ]);
  });

  it('refuses any body on a route without one', async () => {
    const path = '/api/probe/bytes';
    for (const length of ['1', '99999', 'x']) {
      const options = { method: 'DELETE', headers: { 'content-length': length } };
      const refused = await callRoutes(PROBES, path, options);
      expect(await problemOf(refused), length).toEqual([413, 'too_large']);
    }
    for (const length of [null, '0']) {
      const options = { method: 'DELETE', headers: { 'content-length': length } };
      expect((await callRoutes(PROBES, path, options)).status).toBe(200);
    }
    const read = { headers: { 'content-length': '3' } };
    expect((await callRoutes(PROBES, '/api/probe/1/read', read)).status).toBe(413);
  });
});
