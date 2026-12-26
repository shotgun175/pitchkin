import { TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';

/** Timers that go by a test's own clock. */
export class FakeTimers {
  readonly clock: TestClock = testClock(TEST_EPOCH);
  private readonly timers = new Set<{ at: number; fn: () => void }>();

  /** Calls a function after a time, unless it is taken back. */
  readonly after = (ms: number, fn: () => void): (() => void) => {
    const timer = { at: this.clock.now() + ms, fn };
    this.timers.add(timer);
    return () => this.timers.delete(timer);
  };

  /** Sets the clock back. The timers go by the time that passes, so they end when they would have. */
  setBack(ms: number): void {
    this.clock.advance(-ms);
    for (const timer of this.timers) timer.at -= ms;
  }

  /** How many are set. */
  get count(): number {
    return this.timers.size;
  }

  /** Lets time pass, each timer at its time; `settle` waits for what they started. */
  async pass(ms: number, settle: () => Promise<void>): Promise<void> {
    const end = this.clock.now() + ms;
    await settle();
    for (;;) {
      const [next] = [...this.timers].sort((a, b) => a.at - b.at);
      if (next === undefined || next.at > end) break;
      this.timers.delete(next);
      this.clock.advance(Math.max(0, next.at - this.clock.now()));
      next.fn();
      await settle();
    }
    this.clock.advance(end - this.clock.now());
  }
}
