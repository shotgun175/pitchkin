/** Every kind of account event: what happened to an account, its devices and its sign-in methods. */
export const ACCOUNT_EVENT_KINDS = [
  'device.signin',
  'device.signout',
  'devices.signout_all',
  'invite.made',
  'invite.used',
  'password.changed',
  'codes.regenerated',
  'code.used',
  'passkey.added',
  'passkey.removed',
  'passkey.refused',
  'email.changed',
  'email.removed',
  'email.revealed',
  'merge',
  'blocked',
  'unblocked',
  'group.left',
  'group.removed',
  'group.purged',
  'profile.changed',
  'deactivated',
  'reactivated',
  'delete.started',
] as const;

/** A kind of account event. */
export type AccountEventKind = (typeof ACCOUNT_EVENT_KINDS)[number];

/** The account events that alert the account's other devices, because someone else may be behind them. */
export const SECURITY_ALERT_KINDS = [
  'device.signin',
  'password.changed',
  'code.used',
  'passkey.added',
  'passkey.removed',
  'codes.regenerated',
  'email.changed',
  'email.removed',
  'devices.signout_all',
  'merge',
  'delete.started',
  'email.revealed',
  'deactivated',
] as const satisfies readonly AccountEventKind[];

/**
 * The directives of Pitchkin's Content Security Policies, and the narrower names under which a browser
 * reports a script or a style. A phone reports how often each was
 * violated; the Worker counts these names only, because a metric's name must come from a fixed list.
 */
export const CSP_DIRECTIVES = [
  'default-src',
  'script-src',
  'script-src-elem',
  'script-src-attr',
  'style-src',
  'style-src-elem',
  'style-src-attr',
  'img-src',
  'font-src',
  'connect-src',
  'worker-src',
  'manifest-src',
  'media-src',
  'frame-src',
  'child-src',
  'object-src',
  'base-uri',
  'form-action',
  'frame-ancestors',
  'sandbox',
  'require-trusted-types-for',
  'trusted-types',
] as const;
