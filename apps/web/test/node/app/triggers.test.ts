import { seededRng } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { Triggers, type Ended, type Who } from '../../../src/lib/app/triggers';
import { EMPTY_META, type SyncMeta } from '../../../src/lib/sync/types';
import { FakeTimers } from './fake-timers';

const SECOND = 1_000;
const HOUR = 3_600 * SECOND;

/** A page with a round that says what it is told to, and stores its wait as the client does. */
class Page {
  readonly timers = new FakeTimers();
  meta: SyncMeta = { ...EMPTY_META };
  /** When each round began. */
  readonly rounds: number[] = [];
  isOnline = true;
  isVisible = true;
  isStoreAway = false;
  /** Says that something in the queue waits to be sent. */
  hasUnsent = false;
  who: Who = 'here';
  /** What the next rounds do, in order; then all are done. */
  readonly script: (() => Ended | Promise<Ended>)[] = [];
  readonly triggers = new Triggers({
    clock: this.timers.clock,
    after: this.timers.after,
    rng: seededRng(1),
    meta: () => (this.isStoreAway ? Promise.reject(new Error('no')) : Promise.resolve(this.meta)),
    isOnline: () => this.isOnline,
    isVisible: () => this.isVisible,
    hasUnsent: () => this.hasUnsent,
    who: () => this.who,
    round: async () => {
      this.rounds.push(this.now);
      const next = this.script.shift();
      if (next !== undefined) return next();
      this.meta = { ...this.meta, nextAt: this.now + 2 * SECOND };
      return 'done';
    },
  });

  constructor() {
    this.triggers.start();
  }
  get now(): number {
    return this.timers.clock.now();
  }
  /** Lets some rounds bring no answer. The wait that they store is the least one, unless the server named one. */
  fail(times: number, wait = 2 * SECOND, how: Ended = 'failed'): void {
    for (let n = 0; n < times; n += 1)
      this.script.push(() => {
        this.meta = { ...this.meta, nextAt: this.now + wait };
        return how;
      });
  }
  /** Lets time pass, and everything that hangs on it. */
  pass(ms: number): Promise<void> {
    return this.timers.pass(ms, async () => {
      for (let n = 0; n < 30; n += 1) await Promise.resolve();
    });
  }
}

describe('the triggers of a sync', () => {
  it('make one round of three in a second', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(500);
    void page.triggers.fire('visible');
    await page.pass(500);
    void page.triggers.fire('open');
    await page.pass(10 * SECOND);
    expect(page.rounds).toHaveLength(1);
  });

  it('wait for the end of the last wait together, with one timer', async () => {
    const page = new Page();
    page.meta = { ...EMPTY_META, nextAt: page.now + 5 * SECOND };
    const start = page.now;
    for (const trigger of ['open', 'change', 'online'] as const) void page.triggers.fire(trigger);
    await page.pass(0);
    expect(page.timers.count).toBe(1);
    await page.pass(6 * SECOND);
    expect(page.rounds).toEqual([start + 5 * SECOND]);
  });

  it('ask every 30 seconds while the page is seen, and not a second sooner', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(29 * SECOND + 999);
    expect(page.rounds).toHaveLength(1);
    await page.pass(1);
    expect(page.rounds).toHaveLength(2);
    await page.pass(60 * SECOND);
    expect(page.rounds).toHaveLength(4);
  });

  it('ask nothing and set no timer while the page is hidden, and go on when it is seen', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(10 * SECOND);
    page.isVisible = false;
    page.triggers.hidden();
    expect(page.timers.count).toBe(0);
    await page.pass(600 * SECOND);
    expect(page.rounds).toHaveLength(1);
    page.isVisible = true;
    await page.triggers.fire('visible');
    expect(page.rounds).toHaveLength(2);
    await page.pass(30 * SECOND);
    expect(page.rounds).toHaveLength(3);
  });

  it('go on as before when the page is hidden for a moment', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(SECOND);
    page.triggers.hidden();
    await page.triggers.fire('visible');
    expect(page.rounds).toHaveLength(1);
    await page.pass(30 * SECOND);
    expect(page.rounds).toHaveLength(2);
  });

  it('ask again soon when another tab is at it while nobody knows yet who is here', async () => {
    const page = new Page();
    page.who = 'unknown';
    page.script.push(() => 'busy');
    void page.triggers.fire('open');
    await page.pass(3 * SECOND);
    expect(page.rounds).toHaveLength(2);
  });

  it('still send a change that is made just before the page is hidden', async () => {
    const page = new Page();
    page.isVisible = false;
    await page.triggers.fire('change');
    expect(page.rounds).toHaveLength(1);
    expect(page.timers.count).toBe(0);
  });

  it('remember changes made during a round, and make one more round of them', async () => {
    const page = new Page();
    let finish = (): void => undefined;
    page.script.push(() => {
      page.meta = { ...page.meta, nextAt: page.now + 2 * SECOND };
      return new Promise<Ended>((done) => (finish = () => done('done')));
    });
    void page.triggers.fire('open');
    await page.pass(0);
    void page.triggers.fire('change');
    void page.triggers.fire('change');
    await page.pass(0);
    expect(page.rounds).toHaveLength(1);
    finish();
    await page.pass(3 * SECOND);
    expect(page.rounds).toHaveLength(2);
    await page.pass(20 * SECOND);
    expect(page.rounds).toHaveLength(2);
  });

  it('start no round without a network, and one at once when it is back', async () => {
    const page = new Page();
    page.isOnline = false;
    void page.triggers.fire('open');
    void page.triggers.fire('change');
    await page.pass(60 * SECOND);
    expect(page.rounds).toEqual([]);
    expect(page.timers.count).toBe(0);
    page.isOnline = true;
    await page.triggers.fire('online');
    expect(page.rounds).toEqual([page.now]);
  });

  it('stop a timer that is due when the network is gone', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(SECOND);
    page.isOnline = false;
    await page.pass(120 * SECOND);
    expect(page.rounds).toHaveLength(1);
  });

  it('ask once a minute at most on a phone that nobody is signed in on, and only when it is seen', async () => {
    const page = new Page();
    page.who = 'nobody';
    void page.triggers.fire('open');
    await page.pass(59 * SECOND);
    for (const trigger of ['online', 'push', 'change', 'tick', 'visible'] as const)
      await page.triggers.fire(trigger);
    await page.pass(0);
    expect(page.rounds).toHaveLength(1);
    await page.pass(300 * SECOND);
    expect(page.rounds).toHaveLength(1);
    await page.triggers.fire('visible');
    expect(page.rounds).toHaveLength(2);
  });

  it('ask when the network comes while nobody knows yet who is here', async () => {
    const page = new Page();
    page.who = 'unknown';
    await page.triggers.fire('online');
    expect(page.rounds).toHaveLength(1);
    await page.pass(300 * SECOND);
    expect(page.rounds).toHaveLength(1);
  });

  it('go on every 30 seconds when a round leaves something, or stores no wait', async () => {
    const page = new Page();
    // As `refresh` and `waiting` on a disk that takes nothing: the wait that is stored lies in the past.
    for (let n = 0; n < 20; n += 1) page.script.push(() => 'done');
    void page.triggers.fire('open');
    await page.pass(300 * SECOND);
    expect(page.rounds).toHaveLength(11);
  });

  it('wait after a round that threw, whatever asks', async () => {
    const page = new Page();
    page.script.push(() => Promise.reject(new Error('full')));
    void page.triggers.fire('change');
    await page.pass(SECOND);
    void page.triggers.fire('change');
    await page.pass(3 * SECOND);
    expect(page.rounds).toHaveLength(1);
    await page.pass(2 * SECOND);
    expect(page.rounds).toHaveLength(2);
  });

  it('try a change again soon when another tab is at it', async () => {
    const page = new Page();
    page.script.push(() => 'busy');
    void page.triggers.fire('change');
    await page.pass(3 * SECOND);
    expect(page.rounds).toHaveLength(2);
    page.script.push(() => 'busy');
    await page.pass(30 * SECOND);
    expect(page.rounds).toHaveLength(3);
    await page.pass(20 * SECOND);
    expect(page.rounds).toHaveLength(3);
  });

  it('send a change again after the first wait when its round failed, and not with the next tick', async () => {
    const page = new Page();
    page.fail(1);
    void page.triggers.fire('change');
    await page.pass(2_499);
    expect(page.rounds).toHaveLength(1);
    await page.pass(5_001);
    expect(page.rounds).toHaveLength(2);
    // The server has answered, so the change is not wanted any more, whatever became of it.
    await page.pass(20 * SECOND);
    expect(page.rounds).toHaveLength(2);
  });

  it('send a change again soon that was made while another round had to wait', async () => {
    for (const first of ['open', 'visible', 'online', 'push'] as const) {
      const page = new Page();
      page.meta = { ...EMPTY_META, nextAt: page.now + 2 * SECOND };
      void page.triggers.fire(first);
      await page.pass(SECOND);
      page.fail(1);
      void page.triggers.fire('change');
      await page.pass(SECOND);
      expect(page.rounds, first).toHaveLength(1);
      await page.pass(8 * SECOND);
      expect(page.rounds, first).toHaveLength(2);
    }
  });

  it.each(['open', 'online', 'tick'] as const)(
    'go again soon while something waits to be sent, whatever began the round that failed: %s',
    async (first) => {
      const page = new Page();
      page.hasUnsent = true;
      page.fail(2);
      // The start asks for a round of the clock itself.
      if (first !== 'tick') void page.triggers.fire(first);
      await page.pass(2_499);
      expect(page.rounds).toHaveLength(1);
      await page.pass(5_001);
      expect(page.rounds).toHaveLength(2);
      // From the second time on it waits longer: a phone without a network must not knock all the time.
      const [, second = 0] = page.rounds;
      await page.pass(second + 4_999 - page.now);
      expect(page.rounds).toHaveLength(2);
      await page.pass(10_001);
      expect(page.rounds).toHaveLength(3);
    },
  );

  it('do not begin with the first wait again when the network comes and goes', async () => {
    const page = new Page();
    page.hasUnsent = true;
    page.fail(3);
    void page.triggers.fire('online');
    await page.pass(2 * SECOND);
    await page.triggers.fire('online');
    await page.pass(0);
    expect(page.rounds).toHaveLength(2);
    await page.pass(4_999);
    expect(page.rounds).toHaveLength(2);
    await page.pass(10_001);
    expect(page.rounds).toHaveLength(3);
  });

  it('ask a server that takes nothing less often each time', async () => {
    const page = new Page();
    page.fail(100);
    void page.triggers.fire('change');
    await page.pass(HOUR);
    const waits = page.rounds.slice(1).map((at, n) => at - (page.rounds[n] ?? 0));
    expect(waits.length).toBeGreaterThan(10);
    for (const [n, wait] of waits.entries()) {
      const step = [5, 10, 20, 40, 80, 160][n] ?? 300;
      expect(wait).toBeGreaterThanOrEqual(step * 500);
      expect(wait).toBeLessThan(step * 1_500);
    }
  });

  it('ask when nothing comes back less often at first, and then twice a minute at the least', async () => {
    const page = new Page();
    page.fail(200, 2 * SECOND, 'silent');
    void page.triggers.fire('change');
    await page.pass(HOUR);
    const waits = page.rounds.slice(1).map((at, n) => at - (page.rounds[n] ?? 0));
    expect(waits.length).toBeGreaterThan(100);
    for (const [n, wait] of waits.entries()) {
      const step = [5, 10, 20, 40][n] ?? 60;
      expect(wait).toBeGreaterThanOrEqual(step * 500);
      // The changes of others come with the same round, and a phone with nothing to send asks as often.
      expect(wait).toBeLessThanOrEqual(Math.min(step * 1_500, 30 * SECOND));
    }
  });

  it('do not forget how often it failed when another tab was at it', async () => {
    const page = new Page();
    page.hasUnsent = true;
    page.fail(3);
    void page.triggers.fire('change');
    while (page.rounds.length < 3) await page.pass(SECOND);
    page.script.push(() => 'busy');
    page.fail(1);
    while (page.rounds.length < 5) await page.pass(SECOND);
    // The fourth in a row that failed: with the first wait again the next one would come within 7.5 seconds.
    const [, , , , last = 0] = page.rounds;
    await page.pass(last + 19_999 - page.now);
    expect(page.rounds).toHaveLength(5);
    await page.pass(40_001);
    expect(page.rounds).toHaveLength(6);
  });

  it('begin with the first wait again once the server has answered', async () => {
    const page = new Page();
    page.fail(5);
    void page.triggers.fire('change');
    while (page.rounds.length < 6) await page.pass(SECOND);
    await page.pass(3 * SECOND);
    page.fail(1);
    await page.triggers.fire('change');
    expect(page.rounds).toHaveLength(7);
    await page.pass(7_500);
    expect(page.rounds).toHaveLength(8);
  });

  it.each(['online', 'change'] as const)(
    'do not wait so long when there is news: %s',
    async (trigger) => {
      const page = new Page();
      page.fail(6);
      void page.triggers.fire('change');
      while (page.rounds.length < 5) await page.pass(SECOND);
      // By itself the next one would come after 40 seconds at the least.
      await page.pass(SECOND);
      await page.triggers.fire(trigger);
      await page.pass(SECOND);
      expect(page.rounds).toHaveLength(6);
    },
  );

  it('wait for as long as the server says', async () => {
    const page = new Page();
    page.fail(1, 600 * SECOND);
    void page.triggers.fire('change');
    await page.pass(599 * SECOND);
    expect(page.rounds).toHaveLength(1);
    await page.pass(SECOND);
    expect(page.rounds).toHaveLength(2);
  });

  it('do not wait for an hour more when the clock is set back meanwhile', async () => {
    const page = new Page();
    page.fail(5);
    void page.triggers.fire('change');
    while (page.rounds.length < 5) await page.pass(SECOND);
    page.timers.setBack(HOUR);
    await page.pass(120 * SECOND);
    expect(page.rounds.length).toBeGreaterThan(5);
  });

  it('go on with the clock when a round that nobody made a change for failed', async () => {
    const page = new Page();
    page.fail(1);
    void page.triggers.fire('open');
    await page.pass(29 * SECOND);
    expect(page.rounds).toHaveLength(1);
    await page.pass(SECOND);
    expect(page.rounds).toHaveLength(2);
  });

  it('do nothing once they are stopped, and forget what waited', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(SECOND);
    void page.triggers.fire('change');
    page.triggers.stop();
    void page.triggers.fire('change');
    await page.pass(60 * SECOND);
    expect(page.rounds).toHaveLength(1);
    page.triggers.start();
    await page.pass(60 * SECOND);
    expect(page.rounds.length).toBeGreaterThan(1);
  });

  it('do not wait for a time that a clock set back has made far', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(0);
    page.timers.clock.advance(-3_600 * SECOND);
    page.meta = { ...EMPTY_META };
    await page.triggers.fire('visible');
    await page.pass(31 * SECOND);
    expect(page.rounds.length).toBeGreaterThan(1);
  });

  it('go on when the store did not answer for a moment', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(10 * SECOND);
    expect(page.rounds).toHaveLength(1);
    page.isStoreAway = true;
    await page.pass(21 * SECOND);
    void page.triggers.fire('change');
    await page.pass(0);
    expect(page.timers.count).toBe(1);
    page.isStoreAway = false;
    await page.pass(5 * SECOND);
    expect(page.rounds).toHaveLength(2);
    // Nobody waits for the store of a page that is hidden.
    page.isStoreAway = true;
    page.isVisible = false;
    page.triggers.hidden();
    void page.triggers.fire('change');
    await page.pass(0);
    expect(page.timers.count).toBe(0);
  });

  it('do not believe a wait from a time when the clock ran ahead', async () => {
    const page = new Page();
    void page.triggers.fire('open');
    await page.pass(SECOND);
    page.timers.clock.advance(5 * HOUR);
    await page.triggers.fire('change');
    expect(page.rounds).toHaveLength(2);
    page.timers.clock.advance(-5 * HOUR);
    const { now } = page;
    await page.triggers.fire('change');
    expect(page.rounds.slice(2)).toEqual([now]);
    await page.pass(31 * SECOND);
    expect(page.rounds).toHaveLength(4);
  });
});
