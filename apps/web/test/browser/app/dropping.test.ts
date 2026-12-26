import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, AppPorts } from '../../../src/lib/app/app.svelte';
import { serverBy, type Server } from '../../../src/lib/app/ask';
import { CHANNEL, type Told } from '../../../src/lib/app/channel';
import { clearMarker, hasMarker, setMarker } from '../../../src/lib/app/wipe';
import { call } from '../../../src/lib/auth/api';
import type { Reply } from '../../../src/lib/sync';
import { addBill } from '../../node/sync/helpers/make';
import { ANA } from '../../node/sync/helpers/phone';
import { until } from '../db/names';
import { asks, MOM, problem, signedIn, World } from './tab';

// The answer to a request of the last person comes late, and tells the browser to empty the phone.

const SIGN_OUT = '/api/auth/signout';
const PUSH = '/api/push/subscription';
const REVOKED = problem(401, 'device_revoked');

/** An answer that the test holds: whether the server has given it, whether the page still waits, and its way. */
type Held = { hasCome: boolean; isEnded: boolean; arrive: () => void };

/** The browser between the pages and the server. It obeys the header of an answer whenever that arrives. */
class Wire {
  readonly asked: string[] = [];
  private readonly holds: { path: string; reply: Reply | null; held: Held; wait: Promise<void> }[] =
    [];

  constructor(private readonly world: World) {}

  /** The part of a page that asks the server; each page has its own. */
  page(): Partial<AppPorts> & { transport: Server } {
    const server = serverBy(
      (url, init) => this.fetch(url, init),
      (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    );
    return { transport: server, drop: () => server.drop() };
  }

  /** Holds the answer to the next request of a path; `reply` stands in for the server's. */
  hold(path: string, reply: Reply | null = null): Held {
    let arrive = (): void => undefined;
    const wait = new Promise<void>((done) => (arrive = done));
    const held: Held = { hasCome: false, isEnded: false, arrive: () => arrive() };
    this.holds.push({ path, reply, held, wait });
    return held;
  }

  /** Says how often a path was asked for. */
  count(path: string): number {
    return this.asked.filter((each) => each === path).length;
  }

  private async fetch(
    path: string,
    init: { method: string; body?: string; signal: AbortSignal },
  ): Promise<Response> {
    this.asked.push(path);
    const at = this.holds.findIndex((each) => each.path === path);
    const hold = at < 0 ? undefined : this.holds.splice(at, 1)[0];
    const ended = new Promise<never>((_, fail) =>
      init.signal.addEventListener('abort', () => {
        if (hold !== undefined) hold.held.isEnded = true;
        fail(new DOMException('ended', 'AbortError'));
      }),
    );
    ended.catch(() => undefined);
    const body: unknown = init.body === undefined ? undefined : JSON.parse(init.body);
    const { method } = init;
    const reply = hold?.reply ?? (await this.world.ask({ method, path, body }));
    if (hold !== undefined) {
      hold.held.hasCome = true;
      await Promise.race([hold.wait, ended]);
    }
    if (reply.kind !== 'ok' && reply.kind !== 'problem') throw new TypeError('no network');
    const isWiping = reply.kind === 'ok' ? path === SIGN_OUT : reply.code === 'device_revoked';
    if (isWiping) await this.empties();
    return reply.kind === 'ok'
      ? Response.json(reply.body)
      : Response.json(
          { code: reply.code },
          { status: reply.status, headers: { 'Content-Type': 'application/problem+json' } },
        );
  }

  /** What a browser does with `Clear-Site-Data` and the cookie that goes with it. */
  private empties(): Promise<void> {
    this.world.session = null;
    localStorage.clear();
    return new Promise((done) => {
      indexedDB.deleteDatabase(this.world.name).onsuccess = () => done();
    });
  }
}

let world: World;
let wire: Wire;
beforeEach(() => {
  localStorage.clear();
  world = new World();
  wire = new Wire(world);
  // The waits for a round that hangs and for the server, which pass in real time.
  world.takes = (ms) => (ms === 5_000 || ms === 8_000 ? 50 : ms);
  world.before = (r) => {
    if (r.path === SIGN_OUT || r.path === PUSH) return { kind: 'ok', body: {} };
    return null;
  };
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await world.end();
  localStorage.clear();
});

const started = (): Promise<App> => world.started(wire.page());
/** Waits for what is still on its way: a word to the other tabs, or a database that is deleted. */
const moment = (): Promise<void> => new Promise((done) => setTimeout(done, 300));
/** Mom comes in, and types a bill that is not sent. */
async function momTypes(app: App): Promise<void> {
  expect(await app.enter(asks(world, MOM))).toMatchObject({ ok: true });
  await world.quiet();
  await world.network(false);
  await app.create(addBill(1));
}
/** Has the late answer come, and holds what is on the phone to what Mom has left there. */
async function keepsMom(app: App, { arrive }: Held): Promise<void> {
  arrive();
  await moment();
  expect([app.phase, app.identity, world.session]).toEqual(['ready', MOM, MOM]);
  expect(await app.store.outbox()).toHaveLength(1);
}
/** Says a word to all tabs, as another tab does. */
function says(told: Told): void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(told);
  channel.close();
}

describe('a late answer that empties the phone takes nothing from the next person', () => {
  it('when it is that of a sign-out that was left over and given up', async () => {
    await world.stop(await started());
    setMarker();
    const held = wire.hold(SIGN_OUT);
    const app = await started();
    expect([app.phase, app.reason, held.hasCome]).toEqual(['signed_out', 'offline', true]);
    await momTypes(app);
    await keepsMom(app, held);
    expect([held.isEnded, wire.count(SIGN_OUT)]).toEqual([true, 2]);
  });

  it('when it is that of a request that is no round, of another page', async () => {
    const [one, two] = [await started(), await started()];
    const held = wire.hold(PUSH, REVOKED);
    const reply = two['send']({ method: 'DELETE', path: PUSH });
    await until(() => held.hasCome);
    await one.signOut(null);
    const next = await started();
    await momTypes(next);
    await keepsMom(next, held);
    expect(await reply).toEqual({ kind: 'ended' });
  });

  it('when it is that of a round of another page, and she does not wait for it', async () => {
    const [one, two] = [await started(), await started()];
    await world.pass(5_000);
    const held = wire.hold('/api/sync', REVOKED);
    void two.syncNow('push');
    await until(() => held.hasCome);
    await one.signOut(null);
    const next = await started();
    await momTypes(next);
    await keepsMom(next, held);
    expect(held.isEnded).toBe(true);
  });

  it('when she comes in without a sign-out before her, on the same page or on another', async () => {
    const [one, two] = [await started(), await started()];
    const all = [one, two].map((page) => {
      const held = wire.hold(PUSH, REVOKED);
      return { held, reply: page['send']({ method: 'DELETE', path: PUSH }) };
    });
    await until(() => all.every(({ held }) => held.hasCome));
    await momTypes(one);
    for (const { held, reply } of all) {
      await keepsMom(one, held);
      expect(await reply).toEqual({ kind: 'ended' });
    }
    expect(two.identity).toEqual(MOM);
  });

  it('when another request has heard already that the phone was signed out from elsewhere', async () => {
    const app = await started();
    const held = wire.hold(PUSH, REVOKED);
    const reply = app['send']({ method: 'DELETE', path: PUSH });
    await until(() => held.hasCome);
    wire.hold(PUSH, REVOKED).arrive();
    await app['send']({ method: 'PUT', path: PUSH });
    expect(await reply).toEqual({ kind: 'ended' });
  });
});

it('a sign-out that is given up is ended at that moment, and not only when the next one works', async () => {
  const app = await started();
  const held = wire.hold(SIGN_OUT);
  expect(await app.signOut(null)).toEqual({ ended: 'offline' });
  expect(held.isEnded).toBe(true);
});

it('a sign-out ends what its own page has under way', async () => {
  const app = await started();
  const held = wire.hold(PUSH, REVOKED);
  const reply = app['send']({ method: 'DELETE', path: PUSH });
  await until(() => held.hasCome);
  await app.signOut(null);
  expect([held.isEnded, await reply]).toEqual([true, { kind: 'ended' }]);
});

describe('the word that a session is over', () => {
  it.each([{ t: 'wipe', why: 'other_tab', mark: null }, { t: 'who' }] satisfies Told[])(
    'does not end the request that lets somebody in: %o',
    async (told) => {
      world.session = null;
      const page = wire.page();
      const app = await world.started(page);
      const held = wire.hold('/api/auth/signin', { kind: 'ok', body: signedIn(MOM) });
      let heard: Reply | null = null;
      const answer = app.enter(async () => {
        heard = await page.transport.send({ method: 'POST', path: '/api/auth/signin' });
        return { ok: true as const, body: signedIn(MOM) };
      });
      await until(() => held.hasCome);
      says(told);
      await moment();
      expect(held.isEnded).toBe(false);
      held.arrive();
      // After a wipe by another tab the page is over, and cannot store who came.
      await answer.catch(() => undefined);
      expect(heard).toEqual({ kind: 'ok', body: signedIn(MOM) });
    },
  );

  it('has a sign-out that is under way asked for once more, and not wait for a network', async () => {
    await world.stop(await started());
    setMarker();
    world.takes = (ms) => ms;
    const held = wire.hold(SIGN_OUT);
    const app = world.tab(wire.page());
    const start = app.start();
    await until(() => held.hasCome);
    says({ t: 'wipe', why: 'other_tab', mark: null });
    await start;
    await world.quiet();
    expect([app.phase, app.reason, app.pending]).toEqual(['signed_out', null, false]);
    expect([wire.count(SIGN_OUT), hasMarker()]).toEqual([2, false]);
  });

  it('ends one that another tab has finished, and signs nobody else out', async () => {
    await world.stop(await started());
    setMarker();
    world.takes = (ms) => ms;
    const held = wire.hold(SIGN_OUT);
    const app = world.tab(wire.page());
    const start = app.start();
    await until(() => held.hasCome);
    clearMarker();
    world.session = MOM;
    says({ t: 'who' });
    await start;
    await until(() => app.phase === 'ready');
    expect([app.identity, app.pending, world.session]).toEqual([MOM, false, MOM]);
    expect(wire.count(SIGN_OUT)).toBe(1);
  });

  it('leaves the phone to whoever came while a page was signing it out', async () => {
    const app = await started();
    world.takes = (ms) => ms;
    const home = vi.spyOn(world, 'home');
    const held = wire.hold(SIGN_OUT);
    const out = app.signOut(null);
    await until(() => held.hasCome);
    clearMarker();
    says({ t: 'who' });
    expect(await out).toEqual({ ended: 'online' });
    expect(home).toHaveBeenCalledOnce();
    expect(wire.count(SIGN_OUT)).toBe(1);
    expect((await indexedDB.databases()).map(({ name }) => name)).toContain(world.name);
    expect(hasMarker()).toBe(false);
  });

  it.each([
    ['the word of another tab', null],
    ['a session that was just changing', problem(409, 'busy')],
  ])('leaves the phone to whoever came after %s, during the second request', async (_, first) => {
    const app = await started();
    world.takes = (ms) => ms;
    vi.spyOn(world, 'home');
    const [one, two] = [wire.hold(SIGN_OUT, first), wire.hold(SIGN_OUT)];
    const out = app.signOut(null);
    await until(() => one.hasCome);
    if (first === null) says({ t: 'wipe', why: 'other_tab', mark: null });
    else one.arrive();
    await until(() => two.hasCome);
    clearMarker();
    says({ t: 'who' });
    expect(await out).toEqual({ ended: 'online' });
    expect(wire.count(SIGN_OUT)).toBe(2);
    expect((await indexedDB.databases()).map(({ name }) => name)).toContain(world.name);
    expect(hasMarker()).toBe(false);
  });

  it('is not told to a screen as a server that cannot be reached', async () => {
    vi.spyOn(window, 'fetch').mockImplementation(
      (_url, init) =>
        new Promise((_, fail) => {
          init?.signal?.addEventListener('abort', () => fail(new DOMException('', 'AbortError')));
        }),
    );
    // Without a port of the test, so that it is the way of the real screens that ends.
    const app = await world.started();
    const answer = call('POST', '/api/auth/passkey/options', { purpose: 'add' });
    expect(app.identity).toEqual(ANA);
    says({ t: 'who' });
    expect(await answer).toMatchObject({ ok: false, code: 'ended' });
  });
});
