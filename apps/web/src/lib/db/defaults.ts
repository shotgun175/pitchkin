// What the settings are. The service worker reads them too, so nothing here knows the database.
import type { GoneReason } from '@pitchkin/engine';
import type { Locale } from '../i18n/locale';
import type { Identity } from '../sync/types';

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
  /** Whom the notices were switched on for: an account, or a guest as `guest:` and the tag of the device. */
  pushFor: string | null;
  codesUnseen: UnseenCodes[];
  /** The key of the sign-up whose answer is open; empty when it could be more than one request, or another kind. */
  codesAsked: string | null;
  /** Says that the browser was asked to keep what the app stores. */
  keepAsked: boolean;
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
  codesAsked: null,
  keepAsked: false,
};
