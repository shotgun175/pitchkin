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
] as const satisfies readonly Actor[];

/** Whose cookie opens no session, and whether the refusal of it takes it away. */
export const DEAD: Readonly<Partial<Record<Actor, 'keeps' | 'clears'>>> = {
  anonymous: 'keeps',
  deviceRevoked: 'clears',
  deviceExpired: 'clears',
  deviceOldEpoch: 'clears',
  accountDeactivated: 'clears',
};

/** Says whether somebody has a session. */
export const isLive = (actor: Actor): boolean => DEAD[actor] === undefined;

/** Says whether somebody is a guest. */
export const isGuest = (actor: Actor): boolean => (GUESTS as readonly Actor[]).includes(actor);
