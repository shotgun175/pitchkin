import { DEFAULTS, type Settings, type SignupState } from '../../../src/lib/db/settings';

/** The settings of a phone, in memory. */
export class FakeSettings {
  now: Settings;
  /** Says that the phone takes nothing more. */
  isFull = false;

  constructor(first: Partial<Settings> = {}) {
    this.now = { ...DEFAULTS, ...first };
  }

  all(): Promise<Settings> {
    return Promise.resolve({ ...this.now });
  }
  set(patch: Partial<Settings>): Promise<void> {
    return this.update(() => patch);
  }
  update(make: (now: Settings) => Partial<Settings>): Promise<void> {
    if (this.isFull) return Promise.reject(new Error('full'));
    this.now = { ...this.now, ...make(this.now) };
    return Promise.resolve();
  }
}

/** The place of the one sign-up, in memory, for all tabs of a phone. */
export class FakeSignups {
  kept: SignupState | null = null;
  /** Everything that was ever written. */
  readonly written: string[] = [];
  isFull = false;

  get(): Promise<SignupState | null> {
    return Promise.resolve(structuredClone(this.kept));
  }
  put(state: SignupState): Promise<void> {
    if (this.isFull) return Promise.reject(new Error('full'));
    this.written.push(JSON.stringify(state));
    this.kept = structuredClone(state);
    return Promise.resolve();
  }
  clear(): Promise<void> {
    this.kept = null;
    return Promise.resolve();
  }
}
