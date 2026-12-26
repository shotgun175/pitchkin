import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { appPort } from './stack';

/** An answer of a server, as a whole. */
export type Answer = { status: number; headers: http.OutgoingHttpHeaders; body: Buffer };

/** Hands a request on to the stack, whose Worker takes a change only from its own origin. */
export async function askStack(request: http.IncomingMessage, body: Buffer): Promise<Answer> {
  const own = `localhost:${appPort()}`;
  const headers: http.OutgoingHttpHeaders = { ...request.headers, host: own };
  if (headers.origin !== undefined) headers.origin = `http://${own}`;
  const { method, url: path } = request;
  const up = http.request({ host: 'localhost', port: appPort(), method, path, headers });
  up.end(body);
  const [answer] = (await once(up, 'response')) as [http.IncomingMessage];
  const kept: http.OutgoingHttpHeaders = { ...answer.headers };
  delete kept['transfer-encoding'];
  return { status: answer.statusCode ?? 500, headers: kept, body: await bodyOf(answer) };
}

/** Reads all of a request or an answer. */
async function bodyOf(message: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * Stands before the stack at an address of its own, which no other test has: so what it answers there, and
 * what the browser keeps for it, is no matter of theirs.
 *
 * @param answer Answers a request, with its body.
 */
export async function startFront(
  answer: (request: http.IncomingMessage, body: Buffer, to: http.ServerResponse) => Promise<Answer>,
): Promise<{ origin: string; stop: () => void }> {
  const pass = async (request: http.IncomingMessage, to: http.ServerResponse): Promise<void> => {
    const { status, headers, body } = await answer(request, await bodyOf(request), to);
    to.writeHead(status, headers).end(body);
  };
  const server = http.createServer((request, to) => {
    pass(request, to).catch(() => to.destroy());
  });
  server.listen(0, 'localhost');
  await once(server, 'listening');
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
