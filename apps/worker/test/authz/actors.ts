/** Every kind of person who can send a request, from nobody at all to the owner. */
export const ACTORS = [
  /** Has no cookie. */
  'anonymous',
  /** Came in by the link of the own group. */
  'guest',
  /** Came in by the link of the other group. */
  'guestOther',
  /** Was signed out of the own group. */
  'guestRevoked',
  /** Came in by a link that was reset since. */
  'guestOldLink',
  /** Holds a name that an account claimed since. */
  'guestClaimed',
  /** Has an account and a name in the own group; signed in long ago. */
  'account',
  /** The same, signed in a moment ago. */
  'accountFresh',
  /** Has an account and a name in the other group. */
  'accountOther',
  /** Was removed from the own group and is in the other one. */
  'accountRemoved',
  /** Is in the own group and signed in a moment ago after a reset of the password. */
  'accountResetFresh',
  /** Is in the own group and signed in a moment ago with a recovery code. */
  'accountCodeFresh',
  /** Is in the own group, but this device was signed out from elsewhere. */
  'deviceRevoked',
  /** Is in the own group, but the session of this device is over. */
  'deviceExpired',
  /** Is in the own group, but the account ended all older sessions. */
  'deviceOldEpoch',
  /** Is in the own group, but the account was deactivated. */
  'accountDeactivated',
  /** Owns the environment and is in no group; signed in long ago. */
  'ownerStale',
  /** The same, signed in a moment ago. */
  'ownerFresh',
  /** Came in by the link of the own group, as a name that was removed since. */
  'guestRemoved',
  /** Is in the own group as a guest, but the session of this phone is over. */
  'guestExpired',
  /** Is in the own group as a guest, but this phone was signed out. */
  'guestSignedOut',
  /** Has an account and is in the own group by the link alone, as a guest. */
  'accountGuest',
] as const;

/** One of them. */
export type Actor = (typeof ACTORS)[number];

/** Who is a guest; everybody else but the anonymous has an account. */
export const GUESTS = [
  'guest',
  'guestOther',
  'guestRevoked',
  'guestOldLink',
  'guestClaimed',
  'guestRemoved',
  'guestExpired',
  'guestSignedOut',
] as const satisfies readonly Actor[];

/** Whose place in a group comes from its link and belongs to the phone, not to an account. */
export const PLACED = [...GUESTS, 'accountGuest'] as const satisfies readonly Actor[];

/** Whose cookie opens no session, and whether the refusal of it takes it away. */
export const DEAD: Readonly<Partial<Record<Actor, 'keeps' | 'clears'>>> = {
  anonymous: 'keeps',
  deviceRevoked: 'clears',
  deviceExpired: 'clears',
  deviceOldEpoch: 'clears',
  accountDeactivated: 'clears',
  guestExpired: 'clears',
  guestSignedOut: 'clears',
};

/** Says whether somebody has a session. */
export const isLive = (actor: Actor): boolean => DEAD[actor] === undefined;

/** Says whether somebody is a guest. */
export const isGuest = (actor: Actor): boolean => (GUESTS as readonly Actor[]).includes(actor);

/** Says whether what somebody does in a group is written down as done by a guest. */
export const isPlaced = (actor: Actor): boolean => (PLACED as readonly Actor[]).includes(actor);
