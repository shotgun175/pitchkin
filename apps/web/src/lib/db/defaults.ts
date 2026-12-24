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

/** A sign-up by what it gave the person to sign in with, and by the id of its invite. */
export type UnseenCodes = { by: 'passkey' | 'password'; invite: string };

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
  /** The sign-ups that were sent and whose recovery codes were not shown to the end. */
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
