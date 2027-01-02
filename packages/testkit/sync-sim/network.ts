import type { FetchFn } from '../../../apps/web/src/lib/sync/transport';
import type { Stage } from './stage';

/** A request as it reaches the server. */
export type SimRequest = {
  /** The id its log line carries. */
  ray: string;
  method: string;
  path: string;
  body: string | undefined;
  /** The value of the session cookie, or null. */
  cookie: string | null;
};

/** The server's answer, with what its log says about the request. */
export type SimResponse = {
  status: number;
  type: string;
  retryAfter: string | null;
  /** What the answer makes of the session cookie: a new value, null to delete it, undefined for nothing. */
  cookie: string | null | undefined;
  text: string;
  /** How many queries it took, or null when nothing was asked of the database. */
  queries: number | null;
};

/** Hands a request to the server and waits until all its work is done, also what it does after the answer. */
export type ServerFetch = (r: SimRequest) => Promise<SimResponse>;

/** What one request came to, for the checks. */
export type Exchange = {
  phone: string;
  request: SimRequest;
  /** The answer as the server gave it; null when the request never got there. */
  answer: SimResponse | null;
  /** What the phone heard: that answer, another one, or nothing. */
  heard: 'answer' | 'changed' | 'nothing';
  /** Set when it got there after a later one. */
  isLate?: true;
};

/**
 * A fault that stays until it is mended. It sees every request of its phone and may answer in place of the
 * server, change what goes there, or change what comes back.
 */
export type Fault = {
  before?: (r: SimRequest) => SimRequest | SimResponse;
  after?: (r: SimRequest, answer: SimResponse) => SimResponse;
};

/** The cookies of a phone, as its browser keeps them. */
export type Jar = { cookie: string | null };

/** What the network does to one phone. */
type Line = {
  isOffline: boolean;
  once: ('none' | 'lose' | 'cut' | 'drop' | 'double' | 'fail' | 'delay')[];
  /** A request that is under way still. */
  late: SimRequest | null;
  fault: Fault | null;
};

/** A page of Cloudflare's, not of the server's. */
export const errorPage = (status: number): SimResponse => ({
  status,
  type: 'text/html; charset=UTF-8',
  retryAfter: null,
  cookie: undefined,
  text: '<!doctype html><title>Worker threw exception</title>',
  queries: null,
});

/** The network between the phones and the server. It does what it is told, once or until it is told otherwise. */
export class Network {
  /** Every request so far; the model empties it. */
  readonly exchanges: Exchange[] = [];
  private readonly lines = new Map<string, Line>();
  private sent = 0;

  /** Puts a network between the phones on a stage and a server. */
  constructor(
    private readonly server: ServerFetch,
    readonly stage: Stage,
  ) {}

  /** The line of a phone. */
  private line(phone: string): Line {
    let line = this.lines.get(phone);
    if (line === undefined)
      this.lines.set(phone, (line = { isOffline: false, once: [], fault: null, late: null }));
    return line;
  }

  /** Cuts a phone off, or connects it again. */
  offline(phone: string, isOffline = true): void {
    this.line(phone).isOffline = isOffline;
  }

  /** Says whether a phone is cut off. */
  isOffline(phone: string): boolean {
    return this.line(phone).isOffline;
  }

  /** Lets the answer to the next request get lost; the server has done the work. */
  loseNext(phone: string): void {
    this.line(phone).once.push('lose');
  }

  /** Lets the answer to the next request break off after its head: the browser has the cookie, and no more. */
  cutNext(phone: string): void {
    this.line(phone).once.push('cut');
  }

  /** Lets the next request get lost before it arrives. */
  dropNext(phone: string): void {
    this.line(phone).once.push('drop');
  }

  /** Lets the next request arrive a second time, at any moment; nobody hears the second answer. */
  duplicateNext(phone: string): void {
    this.line(phone).once.push('double');
  }

  /** Lets the next request arrive only after a later one was answered; nobody hears its answer. */
  delayNext(phone: string): void {
    this.line(phone).once.push('delay');
  }

  /** Lets the next request end in an error page, before the server sees it. */
  failNext(phone: string): void {
    this.line(phone).once.push('fail');
  }

  /** Lets one request through before whatever comes next. */
  calmNext(phone: string): void {
    this.line(phone).once.push('none');
  }

  /** Forgets what was still to happen to a phone. */
  calm(phone: string): void {
    this.line(phone).once.length = 0;
  }

  /** Breaks the line of a phone until it is mended with null. */
  fault(phone: string, fault: Fault | null): void {
    this.line(phone).fault = fault;
  }

  /** The fetch of a phone's browser: it sends the cookie and keeps the one it gets. */
  fetchFor(phone: string, jar: Jar): FetchFn {
    return async (path, { method, body }) => {
      const answer = await this.carry(phone, jar, {
        ray: `sim-${(this.sent += 1)}`,
        method,
        path,
        body,
        cookie: jar.cookie,
      });
      const headers: Record<string, string | null> = {
        'content-type': answer.type,
        'retry-after': answer.retryAfter,
      };
      return {
        status: answer.status,
        headers: { get: (name) => headers[name.toLowerCase()] ?? null },
        text: () => Promise.resolve(answer.text),
      };
    };
  }

  /** Takes a request there and its answer back, with a turn to wait for on each way. */
  private async carry(phone: string, jar: Jar, sent: SimRequest): Promise<SimResponse> {
    const line = this.line(phone);
    const lost = (answer: SimResponse | null): never => {
      this.exchanges.push({ phone, request: sent, answer, heard: 'nothing' });
      throw new TypeError('no network');
    };
    if (line.isOffline) return lost(null);
    const mishap = line.once.shift();
    if (mishap === 'drop') return lost(null);
    if (mishap === 'delay') {
      line.late = sent;
      return lost(null);
    }
    const { fault } = line;
    const first = fault?.before?.(sent) ?? sent;
    const early = mishap === 'fail' ? errorPage(500) : 'status' in first ? first : null;
    if (early !== null) {
      this.exchanges.push({ phone, request: sent, answer: null, heard: 'changed' });
      return early;
    }
    const request = first as SimRequest;
    if (mishap === 'double') {
      const again = { ...request, ray: `${request.ray}-2` };
      this.stage.spawn(`${phone} again`, async () => {
        const answer = await this.server(again);
        this.exchanges.push({ phone, request: again, answer, heard: 'nothing' });
      });
    }
    await this.stage.schedule(Promise.resolve(), `${phone} to server`);
    const answer = await this.server(request);
    if (line.late !== null) {
      const late = { ...line.late, ray: `${line.late.ray}-late` };
      line.late = null;
      this.stage.spawn(`${phone} late`, async () => {
        const reply = await this.server(late);
        this.exchanges.push({
          phone,
          request: late,
          answer: reply,
          heard: 'nothing',
          isLate: true,
        });
      });
    }
    await this.stage.schedule(Promise.resolve(), `${phone} back`);
    if (mishap === 'cut' && answer.cookie !== undefined) jar.cookie = answer.cookie;
    if (mishap === 'lose' || mishap === 'cut' || line.isOffline) return lost(answer);
    const heard = fault?.after?.(sent, answer) ?? answer;
    this.exchanges.push({
      phone,
      request,
      answer,
      heard: heard === answer && request === sent ? 'answer' : 'changed',
    });
    if (heard.cookie !== undefined) jar.cookie = heard.cookie;
    return heard;
  }
}

/** Puts a network between phones and a server. */
export const makeNetwork = (server: ServerFetch, stage: Stage): Network =>
  new Network(server, stage);
