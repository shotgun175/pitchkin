import type { JoinReply, PhoneOp, SessionReply, SyncRequest } from '@pitchkin/engine';
import { seededRng } from '@pitchkin/testkit';
import { App, type AppPorts } from '../../../src/lib/app/app.svelte';
import { realLimit } from '../../../src/lib/app/lock';
import { clearMarker } from '../../../src/lib/app/wipe';
import { openDb } from '../../../src/lib/db/schema';
import { OUTBOX_LOCK, SYNC_LOCK, type Identity, type Reply } from '../../../src/lib/sync';
import { FakeTimers } from '../../node/app/fake-timers';
import { addBill, bill, G, seat, TAG, uuid } from '../../node/sync/helpers/make';
import { addShared, ANA, type Request } from '../../node/sync/helpers/phone';
import { LedgerServer, type Session } from '../../node/sync/helpers/server';
import { deleteDatabase, newName, until } from '../db/names';
import { isAtWork } from './work';

export { problem } from '../../node/sync/helpers/server';

/** What a phone has stored at some time. */
export type Past = { at: number; rows: ReadonlyMap<string, unknown[]> };

/** One phone: its server, its cookie, its database and its clock. Several tabs may be open on it. */
export class World {
  readonly server = new LedgerServer();
  readonly timers = new FakeTimers();
  readonly name = newName();
  readonly requests: Request[] = [];
  session: Session | null = ANA;
  isOnline = true;
  isVisible = true;
  /** Says how long a wait of so many milliseconds takes; a test that waits for its end cuts it short. */
  takes: (ms: number) => number = (ms) => ms;
  /** Answers in place of the server, or lets a request through with null. */
  before: (r: Request) => Reply | null | Promise<Reply | null> = () => null;
  /** Goes to the start of the app. */
  home: () => void = () => undefined;
  private readonly tabs = new Set<App>();

  constructor() {
    addShared(this.server, G);
  }

  /** Opens the app in a new tab, which has not started yet. */
  tab(more: Partial<AppPorts> = {}): App {
    const app = new App({
      name: this.name,
      clock: this.timers.clock,
      after: this.timers.after,
      pause: (ms) => {
        this.timers.clock.advance(ms);
        return Promise.resolve();
      },
      limit: (ms, fn) => realLimit(this.takes(ms), fn),
      rng: seededRng(this.tabs.size + 1),
      version: '1.0.0',
      transport: {
        send: (r) => this.ask(r),
      },
      isOnline: () => this.isOnline,
      isVisible: () => this.isVisible,
      reload: () => undefined,
      home: () => this.home(),
      ...more,
    });
    this.tabs.add(app);
    return app;
  }

  /** Asks the server, as the browser does for any tab. */
  async ask(r: Request): Promise<Reply> {
    const request = JSON.parse(JSON.stringify(r)) as Request;
    this.requests.push(request);
    const instead = await this.before(request);
    if (instead !== null) return instead;
    if (!this.isOnline) return { kind: 'offline' };
    return this.server.handle(this.session, request, this.timers.clock.now());
  }

  /** Opens the app in a new tab and waits until it knows who is here and its first round is over. */
  async started(more: Partial<AppPorts> = {}): Promise<App> {
    const app = this.tab(more);
    await app.start();
    await this.quiet();
    return app;
  }

  /** Copies what the phone has stored, for other phones with the same past. */
  async past(): Promise<Past> {
    const db = openDb({ name: this.name });
    try {
      const rows = new Map<string, unknown[]>();
      for (const table of db.tables) rows.set(table.name, await table.toArray());
      return { at: this.timers.clock.now(), rows };
    } finally {
      db.close();
    }
  }

  /** Gives a phone that is new the past of another one, before any tab is open on it. */
  async begin({ at, rows }: Past): Promise<void> {
    this.timers.clock.advance(at - this.timers.clock.now());
    const db = openDb({ name: this.name });
    try {
      await db.transaction('rw', db.tables, async () => {
        for (const table of db.tables) await table.bulkAdd(rows.get(table.name) ?? []);
      });
    } finally {
      db.close();
    }
  }

  /** Closes a tab, as when the app is stopped. */
  async stop(app: App): Promise<void> {
    app.close();
    this.tabs.delete(app);
    await this.quiet();
  }

  /** Waits until no round and no change of the queue is under way in any tab, and no store is asked. */
  async quiet(): Promise<void> {
    let calm = 0;
    await until(() => {
      const isBusy = isAtWork() || [...this.tabs].some((app) => app['working'] > 0);
      // One look is not enough: a word to another tab is on its way for a moment, and nobody works then.
      calm = isBusy ? 0 : calm + 1;
      return calm > 3;
    });
  }

  /** Lets time pass in all tabs. */
  pass(ms: number): Promise<void> {
    return this.timers.pass(ms, () => this.quiet());
  }

  /** Cuts the network, or brings it back, and tells the page. */
  async network(isOnline: boolean): Promise<void> {
    this.isOnline = isOnline;
    window.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
    await this.quiet();
  }

  /** Hides the page, or shows it, and tells it. */
  async show(isVisible: boolean): Promise<void> {
    this.isVisible = isVisible;
    document.dispatchEvent(new Event('visibilitychange'));
    await this.quiet();
  }

  /** The syncs that were sent. */
  get syncs(): SyncRequest[] {
    return this.requests
      .filter(({ path }) => path === '/api/sync')
      .map(({ body }) => body as SyncRequest);
  }

  /** The ids of all ops that were sent. */
  get sent(): string[] {
    return this.syncs.flatMap(({ ops }) => ops.map(({ id }) => id));
  }

  /** Closes everything. */
  async end(): Promise<void> {
    for (const app of this.tabs) app.close();
    // A test that failed may have left a round that never ends.
    for (const name of [SYNC_LOCK, OUTBOX_LOCK])
      await navigator.locks.request(name, { steal: true }, () => undefined);
    await deleteDatabase(this.name);
    // The next file may get the same page, and its phones would begin with a sign-out that was not finished.
    clearMarker();
  }
}

/** Mom, as a guest and with an account of her own, on another device than Ana's. */
export const MOM: Session = { tag: 'tag-of-phone-mom', account: uuid('account', 7) };
export const GUEST: Session = { tag: TAG, account: null };

/** The answer to a sign-in. */
export const signedIn = (me: Identity): SessionReply => ({
  account: { id: me.account ?? '', name: 'Mom' },
  fresh: true,
  me,
});

/** Sends what changes who is here, as `enter` takes it, and lets the server know the new cookie. */
export const asks =
  (world: World, session: Session, body: JoinReply | SessionReply = signedIn(session)) =>
  (): Promise<{ ok: true; body: JoinReply | SessionReply }> => {
    world.session = session;
    return Promise.resolve({ ok: true, body });
  };

/** The answer to a join. */
export const joined = (me: Identity, g = G, as = seat(3)): JoinReply => ({
  group: g,
  seat: as,
  me,
});

/** An op with a new op id, for a second one of a kind. */
export const again = (op: PhoneOp, n: number): PhoneOp => ({ ...op, id: uuid('op', n) });

/** A change to a bill, made on its first state. */
export const edit = (n: number, op: number, b = 1, d = 'Dinner'): ReturnType<typeof addBill> => {
  const e = uuid('thing', n);
  const made = addBill(op);
  return { ...made, e, b, ep: 1, s: bill(e, [seat(1), seat(2)], 1_000, d) } as typeof made;
};
/** Answers a sync in place of the server. */
export const syncsGet =
  (reply: Reply) =>
  ({ path }: { path: string }): Reply | null =>
    path === '/api/sync' ? reply : null;
