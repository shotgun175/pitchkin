import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../../src/lib/app/app.svelte';
import { addBill, bill, G, G2, seat, uuid } from '../../node/sync/helpers/make';
import { ANA } from '../../node/sync/helpers/phone';
import { asks, problem, syncsGet, World } from './tab';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

let world: World;
beforeEach(() => {
  world = new World();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  vi.restoreAllMocks();
});

/** Sees a value of the app change, as a screen does. */
function watched<T>(read: () => T): { readonly seen: T[]; stop: () => void } {
  const seen: T[] = [];
  const stop = $effect.root(() => {
    $effect(() => void seen.push(read()));
  });
  return { seen, stop };
}

describe('the time that passes while nothing else happens', () => {
  it('makes a change one that has waited for a day', async () => {
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1));
    const { seen, stop } = watched(() => app.unsent.over24h);
    const rest = app.watchTime();
    world.timers.clock.advance(24 * HOUR - 2 * MINUTE);
    await world.pass(MINUTE);
    expect(app.unsent.over24h).toBe(false);
    await world.pass(MINUTE);
    expect(app.unsent.over24h).toBe(true);
    expect(seen.at(-1)).toBe(true);
    rest();
    stop();
  });

  it('is told every minute, until nobody asks any more', async () => {
    const app = await world.started();
    // Nobody sees the page, so that no round of the sync takes time here.
    await world.show(false);
    const { seen, stop } = watched(() => app.time);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    const rest = app.watchTime();
    await world.pass(2 * MINUTE);
    await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(3));
    expect(app.time).toBe(world.timers.clock.now());
    rest();
    const { length } = seen;
    await world.pass(2 * MINUTE);
    expect(seen).toHaveLength(length);
    stop();
  });
});

describe('a form', () => {
  it('can be saved only while somebody is here', async () => {
    const app = world.tab();
    expect(app.canSave).toBe(false);
    await app.start();
    await world.quiet();
    expect(app.canSave).toBe(true);
    world.session = null;
    await world.pass(31 * SECOND);
    expect(app.phase).toBe('signed_out');
    expect(app.canSave).toBe(false);
  });

  it('cannot be saved while it is asked who is here', async () => {
    const app = await world.started();
    let answer: () => void = () => undefined;
    const entered = app.enter(async () => {
      await new Promise<void>((done) => (answer = done));
      return asks(world, ANA)();
    });
    await vi.waitFor(() => expect(app.asking).toBe(true));
    expect(app.canSave).toBe(false);
    await vi.waitFor(() => {
      answer();
      expect(app.asking).toBe(false);
    });
    await entered;
    expect(app.canSave).toBe(true);
  });
});

describe('a start after an answer that was lost', () => {
  /** Loses the answer to a sign-in, and starts the app anew. */
  async function lost(app: App): Promise<App> {
    await app.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    await world.stop(app);
    return world.tab();
  }

  it('shows the groups, and saves nothing before the server has said who is here', async () => {
    const app = await lost(await world.started());
    await app.start();
    expect(app.phase).toBe('ready');
    expect(app.canSave).toBe(false);
    await world.pass(5 * SECOND);
    expect(app.canSave).toBe(true);
  });

  it('says so when it turns out that nobody is, until somebody signs in', async () => {
    world.session = null;
    const app = await lost(await world.started());
    await app.start();
    await world.quiet();
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'unsure' });
    // A server that is closed does not say who is here, so what the person has to do is still the same.
    world.before = syncsGet(problem(503, 'maintenance'));
    await world.show(false);
    await world.pass(2 * MINUTE);
    await world.show(true);
    expect(app.last?.status).toBe('maintenance');
    expect(app.reason).toBe('unsure');
    world.before = () => null;
    await app.enter(asks(world, ANA));
    expect(app).toMatchObject({ phase: 'ready', reason: null });
  });

  it('says instead what is kept, when something is', async () => {
    const before = await world.started();
    world.isOnline = false;
    await before.create(addBill(1));
    const app = await lost(before);
    world.isOnline = true;
    world.session = null;
    await app.start();
    await world.pass(5 * SECOND);
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'expired' });
  });

  it('says nothing of it on any other start', async () => {
    world.session = null;
    expect(await world.started()).toMatchObject({ phase: 'signed_out', reason: null });
  });
});

describe('what the app says of the first answer', () => {
  it('is that there is none yet, until a round has got one', async () => {
    world.before = () => ({ kind: 'offline' });
    const app = await world.started();
    expect(app.answered).toBe(false);
    world.before = () => null;
    await app.enter(asks(world, ANA));
    await world.pass(5 * SECOND);
    expect(app.answered).toBe(true);
  });
});

describe('the groups with changes that were refused', () => {
  it('are named once each, the one of the first change first', async () => {
    const app = await world.started();
    expect(app.refusedIn).toEqual([]);
    await world.network(false);
    await app.create(addBill(1));
    // The server has not this name, so it refuses the bill.
    await app.create({
      ...addBill(2),
      s: bill(uuid('thing', 2), [seat(1), seat(9)]),
    } as ReturnType<typeof addBill>);
    await world.network(true);
    await world.pass(5 * SECOND);
    expect(app.unsent.blocked).toBe(1);
    expect(app.refusedIn).toEqual([G]);
    const [item] = await app.store.outbox();
    if (item === undefined) throw new Error('there is no such item');
    const again = [G2, G, G2].map((g, n) => ({
      ...item,
      id: uuid('op', 50 + n),
      n: item.n + 1 + n,
      g,
    }));
    await app.store.commit({ outboxPut: again });
    await vi.waitFor(() => expect(app.refusedIn).toEqual([G, G2]));
  });
});
