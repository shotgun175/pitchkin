import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';

/** A proxy that forwards nothing. It refuses every request and records its host, as `<host>:<port>`. */
export type OffsiteProxy = { url: string; hosts: string[]; stop(): Promise<void> };

const REFUSAL = 'HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n';
/** What is recorded for a request that names no host, because it still tried to leave this machine. */
const UNREADABLE = 'unreadable';
/** How long an address and its headers may be together, and what is recorded for a request with longer ones. */
const MAX_HEAD = 64 * 1024;
const TOO_LONG = 'too long to read';

/** The host and port that a request is for, and nothing else of its address, which may hold a secret. */
function hostOf({ method, url = '', headers }: IncomingMessage): string {
  let address = `http://${headers.host ?? ''}`;
  if (method === 'CONNECT') address = `https://${url}`;
  // WebKit sends a ws: address as a plain upgrade, with a path only and the Host header.
  else if (/^\w+:\/\//.test(url)) address = url;
  try {
    const { protocol, hostname, port } = new URL(address);
    return `${hostname}:${port || (/^(https|wss):$/.test(protocol) ? '443' : '80')}`;
  } catch {
    return UNREADABLE;
  }
}

/** Starts the proxy on this machine, on any free port. */
export async function startOffsiteProxy(): Promise<OffsiteProxy> {
  const hosts: string[] = [];
  const sockets = new Set<Socket>();
  // Node would answer a request without a Host header by itself, and nobody would hear of it.
  const server = createServer({ requireHostHeader: false, maxHeaderSize: MAX_HEAD });
  const refuse = (socket: Duplex, host: string): void => {
    hosts.push(host);
    socket.end(REFUSAL);
  };
  const answer = (request: IncomingMessage, response: ServerResponse): void => {
    hosts.push(hostOf(request));
    response.writeHead(403, { connection: 'close' }).end();
  };
  // An Upgrade comes here too, as long as nobody listens for the event of that name.
  server.on('request', answer);
  // An Expect header that Node does not know, which it would answer by itself too.
  server.on('checkExpectation', answer);
  server.on('connect', (request: IncomingMessage, socket: Duplex) =>
    refuse(socket, hostOf(request)),
  );
  server.on('clientError', (error: NodeJS.ErrnoException, socket) => {
    // Node's parser gives these codes. Any other error is a client that went away.
    if (error.code?.startsWith('HPE_') && socket.writable)
      refuse(socket, error.code === 'HPE_HEADER_OVERFLOW' ? TOO_LONG : UNREADABLE);
    else socket.destroy();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    // A client may hang up before it has read the refusal.
    socket.on('error', () => socket.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hosts,
    stop: async () => {
      const closed = once(server, 'close');
      server.close();
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

/**
 * The mark of a request that no test has answered for. The test that made it has passed already, so a second
 * try of the test that hears of it proves nothing: retry-reporter.ts ends a run that saw this as failed.
 */
export const LEFTOVER = 'OffsiteLeftover';

/** Throws when hosts arrived that no test has answered for, and empties the list, so that it says so once. */
export function refuseLeftovers(hosts: string[], when: string): void {
  const late = hosts.splice(0);
  if (late.length === 0) return;
  const error = new Error(`asked for ${when}: ${late.join(', ')}`);
  error.name = LEFTOVER;
  throw error;
}

/** Runs the proxy for as long as a Playwright worker lives. */
export async function withOffsiteProxy(use: (proxy: OffsiteProxy) => Promise<void>): Promise<void> {
  const proxy = await startOffsiteProxy();
  try {
    await use(proxy);
  } finally {
    await proxy.stop();
  }
  refuseLeftovers(proxy.hosts, 'by the last test of this worker');
}
