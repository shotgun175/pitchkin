import { DEFAULTS, type Settings } from './defaults';
import { askTwice } from './errors';
import type { PitchkinDb } from './schema';

export { DEFAULTS, type GoneGroup, type Settings, type UnseenCodes } from './defaults';

/** Reads and changes the settings. */
export class SettingsStore {
  private readonly db: PitchkinDb;

  /** Creates it on an opened database. */
  constructor(db: PitchkinDb) {
    this.db = db;
  }

  /** All settings, with the default for each that was never set. */
  all(): Promise<Settings> {
    return askTwice(this.db, () => this.read());
  }

  /** Changes the settings that are given. */
  set(patch: Partial<Settings>): Promise<void> {
    return this.update(() => patch);
  }

  /** Changes settings by what they are now, with no other tab in between. */
  async update(make: (now: Settings) => Partial<Settings>): Promise<void> {
    await this.db.transaction('rw', this.db.settings, async () => {
      const patch = make(await this.read());
      await this.db.settings.bulkPut(
        Object.entries(patch).map(([key, value]) => ({ key, value: value as unknown })),
      );
    });
  }

  /** Reads them, also as a part of a change. */
  private async read(): Promise<Settings> {
    const rows = await this.db.settings.toArray();
    const set = Object.fromEntries(rows.map(({ key, value }) => [key, value]));
    const all: Settings = { ...structuredClone(DEFAULTS), ...set };
    // Something else than a list there would end every sign-up of this phone with an error.
    return Array.isArray(all.codesUnseen) ? all : { ...all, codesUnseen: [] };
  }
}

/** A sign-up with a password that waits for the person to confirm the email. */
export type SignupState = {
  invite: { id: string; secret: string };
  name: string;
  email: string;
  uid: string;
  step: 'verify';
  made: boolean;
  sent: boolean;
  startedAt: number;
};

/** How long an invite is good for. */
export const INVITE_LIFE = 14 * 86_400_000;
/** The key of the one sign-up there can be. */
const KEY = 'state';

/** Keeps a sign-up while the person is away in their mail; never the password, nor a token. */
export class SignupStore {
  private readonly db: PitchkinDb;

  /** Creates it on an opened database. */
  constructor(db: PitchkinDb) {
    this.db = db;
  }

  /** The sign-up that is under way, for a banner: it only reads, as a question must that is asked again and again. */
  async peek(now: number): Promise<SignupState | null> {
    const state = (await this.db.signup.get(KEY))?.value ?? null;
    return state !== null && now - state.startedAt < INVITE_LIFE ? state : null;
  }

  /** The sign-up that is under way; one whose invite has run out by now is deleted. */
  async get(now: number): Promise<SignupState | null> {
    const row = await askTwice(this.db, () => this.db.signup.get(KEY));
    const state = row?.value ?? null;
    if (state === null || now - state.startedAt < INVITE_LIFE) return state;
    await this.clear();
    return null;
  }

  /** Keeps a sign-up in place of the last one. */
  async put(state: SignupState): Promise<void> {
    await this.db.signup.put({ key: KEY, value: state });
  }

  /** Forgets it. */
  clear(): Promise<void> {
    return this.db.signup.delete(KEY);
  }
}
