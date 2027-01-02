import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { seededRng, TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';
import {
  pausingDb,
  type Server,
  type ServerFetch,
  type SimRequest,
  type SimResponse,
  type Turns,
} from '@pitchkin/testkit/sync-sim';
import { CountingDb } from '../../src/db/counting';
import { makeDeps, overrideDeps, type Deps } from '../../src/deps';
import worker from '../../src/index';
import { d1Db, type Db } from '../../src/ports/db';
import type { ErrorLine, RequestLine } from '../../src/ports/logger';
import { KeptNames } from '../../src/write/names';
import { fakeRateLimit, keepingUsage } from '../helpers/fakes';
import { requestTo } from '../helpers/request';
import { ISSUER } from '../helpers/tokens';

/** What a story may change of the server. */
export type ServerOptions = {
  /** How often the limits of a day fit into it. */
  capScale?: number;
  limits?: Partial<Deps['limits']>;
  /** Puts something between the server and its database, such as a fault. */
  db?: (inner: Db) => Db;
  /** Does something right before a request gets there. */
  arrives?: (r: SimRequest) => Promise<void>;
  /** Hears the log line of each request, with the request. */
  hears?: (line: RequestLine, r: SimRequest) => void;
  /** Takes the place of other parts of the server. */
  parts?: Partial<Omit<Deps, 'db' | 'env' | 'log'>>;
};

/**
 * The real Worker with its real local database, a clock that the story moves, and everything else that
 * would reach the outside as a fake. A login is its own token, so that signing in needs no keys.
 */
export class SimServer implements Server {
  readonly clock: TestClock = testClock(TEST_EPOCH);
  /** What the log says went wrong, since the model last took it. */
  readonly errors: ErrorLine[] = [];
  readonly ledger: Db = d1Db(env.LEDGER);
  readonly paused: Db;
  private readonly lines = new Map<string, RequestLine>();
  private readonly env: Deps['env'];
  private readonly arrives: (r: SimRequest) => Promise<void>;
  private readonly hears: NonNullable<ServerOptions['hears']>;

  /** Puts the parts of a story into the Worker, for every request that follows. */
  constructor(
    turns: Turns,
    {
      capScale = 1,
      limits = {},
      db = (inner) => inner,
      arrives = () => Promise.resolve(),
      hears = () => undefined,
      parts: others = {},
    }: ServerOptions = {},
  ) {
    this.arrives = arrives;
    this.hears = hears;
    // Nothing of the story before stays.
    overrideDeps(null);
    const made = makeDeps(env as Env);
    this.paused = pausingDb(this.ledger, turns);
    const ledger = db(this.paused);
    this.env = { ...made.env, capScale };
    const parts: Partial<Deps> = {
      env: this.env,
      clock: this.clock,
      rng: seededRng(24),
      limits: { ...made.limits, ...limits },
      rate: fakeRateLimit(true),
      usage: keepingUsage(),
      // The ids of all stories are the same ones, so the names of one group would be found for another.
      names: new KeptNames(),
      log: {
        request: (line) => void this.lines.set(line.rid, line),
        run: () => undefined,
        error: (line) => void this.errors.push(line),
      },
      tokens: {
        verify: (login, now) => {
          const seconds = Math.floor(now / 1_000);
          const token = { iss: ISSUER, sub: login, email: 'ana@example.com', emailVerified: true };
          return Promise.resolve({ ...token, authTime: seconds, iat: seconds });
        },
      },
      passwords: {
        passwordUpdatedAt: () => Promise.resolve({ at: TEST_EPOCH - 1 }),
        sendReset: () => Promise.resolve('sent'),
      },
      ...others,
      // Read anew for every request, so that each counts its own queries.
      get db() {
        return new CountingDb(ledger);
      },
    };
    overrideDeps(parts);
  }

  /** Asks every app for a version from now on, as a release does that older ones cannot read. */
  require(version: string): void {
    this.env.minClientVersion = version;
  }

  /** The parts of one run of the jobs. */
  deps(): Deps {
    return makeDeps(env as Env);
  }

  /**
   * Hands a request to the Worker, and waits until its work is done, also what it does after the answer.
   * It calls the Worker's own handler, not its address: the requests that wait for each other in a story
   * may not be of different contexts, for the runtime lets none of them wake another one's.
   */
  readonly fetch: ServerFetch = async (r: SimRequest): Promise<SimResponse> => {
    await this.arrives(r);
    const { ray, method, path, body, cookie: sent } = r;
    const request = requestTo(path, {
      method,
      body,
      cookie: sent ?? undefined,
      headers: { 'cf-ray': ray },
    });
    const context = createExecutionContext();
    const response = await worker.fetch(request, env as Env, context);
    await waitOnExecutionContext(context);
    const text = await response.text();
    const line = this.lines.get(ray);
    this.lines.delete(ray);
    if (line !== undefined) this.hears(line, r);
    const [cookie] = response.headers.getSetCookie();
    const value = cookie === undefined ? undefined : (/^pk_s=([^;]*)/.exec(cookie)?.[1] ?? '');
    return {
      status: response.status,
      type: response.headers.get('content-type') ?? '',
      retryAfter: response.headers.get('retry-after'),
      cookie: value === '' ? null : value,
      text,
      queries: line?.q ?? null,
    };
  };
}
