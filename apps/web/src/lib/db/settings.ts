import type { GoneReason } from '@pitchkin/engine';
import type { Locale } from '../i18n/index.svelte';
import type { Identity } from '../sync';
import { askTwice } from './errors';
import type { PitchkinDb } from './schema';

/** A group that is no longer on the phone. */
export type GoneGroup = {
  id: string;
  /** Null when the person who is here now must not read it. */
  name: string | null;
  why: GoneReason;
  at: number;
};

/** A sign-up that was sent and whose recovery codes were not shown to the end. */
export type UnseenCodes = {
  by: 'passkey' | 'password';
  /** The id of its invite. */
  invite: string;
  /** What it gave the person to sign in with: the id of the passkey, or that of the login. */
  key: string;
  /** Whose it is; null while nobody can tell. */
  account: string | null;
  at: number;
};

/** What the app remembers of itself on this phone. It outlasts every wipe but a full sign-out. */
export type Settings = {
  theme: 'system' | 'light' | 'dark';
  language: 'auto' | Locale;
  notices: 'unasked' | 'on' | 'off';
  installHiddenAt: number | null;
  hiddenNotices: string[];
  goneGroups: GoneGroup[];
  /** Whose groups those were, so that nobody else reads their names. */
  goneOf: Identity | null;
  /** The account the notices were switched on for. */
  pushFor: string | null;
  codesUnseen: UnseenCodes[];
};

/** The settings of a phone on which nobody changed any. */
export const DEFAULTS: Settings = {
  theme: 'system',
  language: 'auto',
  notices: 'unasked',
  installHiddenAt: null,
  hiddenNotices: [],
  goneGroups: [],
  goneOf: null,
  pushFor: null,
  codesUnseen: [],
};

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
